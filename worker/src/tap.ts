import { DurableObject } from 'cloudflare:workers';
import { sha256, stringToHex, type Address, type Hex } from 'viem';
import { brief, TapWallet } from './chain';
import { refuse, SAY, type Reply } from './replies';
import { readSettings, type Env, type Settings } from './settings';

/** More people than this waiting for a drip would wait too long. They are asked to come back. */
const LONGEST_LINE = 20;
/** Asking again this soon gets the same transfer back, not a second one. */
const STILL_ON_ITS_WAY = 60_000;
/** A transfer that the nodes still do not count after this time is lost. Its number is used again. */
const NONCE_MEMORY = 60_000;
const BALANCE_MEMORY = 30_000;
const DAY = 86_400_000;
const LINKS_PER_IP_PER_DAY = 30;
const LINKS_PER_DAY = 2_000;

export interface TapStatus {
  tap: 'ready' | 'low' | 'off';
  dripsToday: number;
  dripsPerDay?: number;
  address?: Address;
  /** For the operator: why the tap is off. */
  reason?: string;
}

/**
 * The tap. There is exactly one of these, so drips leave one after the other: no two transfers get the same
 * number, and the counters are exact.
 *
 * What it stores: for each wallet, how many drips it had and the last one. For each network address (IP), a
 * hash with a random salt and two counts, drips and invite links. Hashes and salt are deleted at the end of the day (UTC). Cloudflare can
 * still restore them for 30 days (point-in-time recovery), which the README says.
 */
export class GasTap extends DurableObject<Env> {
  readonly #sql: SqlStorage;
  #line: Promise<unknown> = Promise.resolve();
  #waiting = 0;
  #seenBalance?: { value: bigint; at: number };

  constructor(state: DurableObjectState, env: Env) {
    super(state, env);
    this.#sql = state.storage.sql;
    this.#sql.exec(`
      CREATE TABLE IF NOT EXISTS wallets (address TEXT PRIMARY KEY, drips INTEGER NOT NULL, hash TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS visitors (ip TEXT PRIMARY KEY, drips INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS inviters (ip TEXT PRIMARY KEY, links INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS today (day INTEGER NOT NULL, salt TEXT NOT NULL, drips INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS sent (nonce INTEGER PRIMARY KEY, at INTEGER NOT NULL);
    `);
  }

  async drip(address: Address, ip: string): Promise<Reply> {
    if (this.#waiting >= LONGEST_LINE) return refuse(503, SAY.busy, 60);
    ++this.#waiting;
    const turn = this.#line.then(() => this.#serve(address.toLowerCase() as Address, ip));
    this.#line = turn.catch(() => undefined);
    try {
      return await turn;
    } catch (error) {
      console.error('A drip failed:', brief(error));
      return refuse(503, SAY.noAnswer, 60);
    } finally {
      --this.#waiting;
    }
  }

  async status(): Promise<TapStatus> {
    const dripsToday = this.#today().drips;
    try {
      const settings = readSettings(this.env);
      const wallet = new TapWallet(settings);
      const ready = (await this.#ownBalance(wallet)) >= settings.reserve + settings.drip;
      return { tap: ready ? 'ready' : 'low', dripsToday, dripsPerDay: settings.perDay, address: wallet.address };
    } catch (error) {
      return { tap: 'off', dripsToday, reason: brief(error) };
    }
  }

  /** Counts an invite link. False if this network, or everybody together, has made too many today. */
  async mayInvite(ip: string): Promise<boolean> {
    const inviter = this.#visitor(ip);
    const { day } = this.#today();
    const all = this.#sql.exec<{ links: number }>('SELECT COALESCE(SUM(links), 0) AS links FROM inviters').one().links;
    const own = this.#sql.exec<{ links: number }>('SELECT links FROM inviters WHERE ip = ?', inviter).toArray()[0]?.links ?? 0;
    if (own >= LINKS_PER_IP_PER_DAY || all >= LINKS_PER_DAY) return false;
    this.#sql.exec('INSERT INTO inviters VALUES (?, 1) ON CONFLICT (ip) DO UPDATE SET links = links + 1', inviter);
    void this.ctx.storage.setAlarm((day + 1) * DAY);
    return true;
  }

  /** Runs at the end of each day that had visitors, so that nothing about them stays until the next visit. */
  async alarm() {
    this.#today();
  }

  // ----------------------------------------------------------------------------------------------

  async #serve(address: Address, ip: string): Promise<Reply> {
    let settings: Settings;
    try {
      settings = readSettings(this.env);
    } catch (error) {
      console.error('The tap is off:', brief(error));
      return refuse(503, SAY.off);
    }
    const last = this.#wallet(address);
    if (last && Date.now() - last.at < STILL_ON_ITS_WAY) return { status: 200, body: { hash: last.hash } };

    const visitor = this.#visitor(ip);
    const refusal = this.#overLimit(settings, last?.drips ?? 0, visitor);
    if (refusal) return refusal;

    const wallet = new TapWallet(settings);
    const [has, own, gasPrice, nextNonce] = await Promise.all([
      wallet.balance(address),
      wallet.balance(wallet.address),
      wallet.gasPrice(),
      wallet.nextNonce(),
    ]);
    if (has >= settings.enough) return refuse(400, SAY.hasEnough);
    this.#seenBalance = { value: own, at: Date.now() };
    if (own < settings.reserve + wallet.cost(gasPrice)) return refuse(503, SAY.low);

    const nonce = this.#freshNonce(nextNonce);
    const { raw, hash } = await wallet.sign({ to: address, nonce, gasPrice });
    if (!(await wallet.broadcast(raw, hash))) return refuse(503, SAY.refused, 60);
    this.#count(address, visitor, hash, nonce);
    return { status: 200, body: { hash } };
  }

  #overLimit(settings: Settings, dripsToWallet: number, visitor: string): Reply | undefined {
    if (dripsToWallet >= settings.perAddress) return refuse(429, SAY.addressLimit);
    const tomorrow = Math.ceil((DAY - (Date.now() % DAY)) / 1000);
    if (this.#visitorDrips(visitor) >= settings.perIpPerDay) return refuse(429, SAY.ipLimit, tomorrow);
    if (this.#today().drips >= settings.perDay) return refuse(429, SAY.dayLimit, tomorrow);
    return undefined;
  }

  /**
   * The nodes may not count our last transfers yet, so for a minute we trust our own memory as well. After
   * that, the number they are waiting for has to be filled: every later transfer is stuck behind it.
   */
  #freshNonce(fromChain: number) {
    const uncounted = this.#sql.exec<{ nonce: number; at: number }>('SELECT nonce, at FROM sent WHERE nonce >= ? ORDER BY nonce', fromChain).toArray();
    const [next] = uncounted;
    const onItsWay = next?.nonce === fromChain && Date.now() - next.at < NONCE_MEMORY;
    return onItsWay ? uncounted.at(-1)!.nonce + 1 : fromChain;
  }

  #count(address: Address, visitor: string, hash: Hex, nonce: number) {
    const now = Date.now();
    const { day } = this.#today();
    this.ctx.storage.transactionSync(() => {
      this.#sql.exec(
        `INSERT INTO wallets VALUES (?1, 1, ?2, ?3)
         ON CONFLICT (address) DO UPDATE SET drips = drips + 1, hash = ?2, at = ?3`,
        address, hash, now,
      );
      this.#sql.exec('INSERT INTO visitors VALUES (?, 1) ON CONFLICT (ip) DO UPDATE SET drips = drips + 1', visitor);
      this.#sql.exec('UPDATE today SET drips = drips + 1');
      this.#sql.exec('DELETE FROM sent WHERE at < ?', now - DAY);
      this.#sql.exec('INSERT OR REPLACE INTO sent VALUES (?, ?)', nonce, now);
    });
    void this.ctx.storage.setAlarm((day + 1) * DAY);
  }

  #wallet(address: Address) {
    return this.#sql.exec<{ drips: number; hash: Hex; at: number }>('SELECT drips, hash, at FROM wallets WHERE address = ?', address).toArray()[0];
  }

  #visitorDrips(visitor: string) {
    return this.#sql.exec<{ drips: number }>('SELECT drips FROM visitors WHERE ip = ?', visitor).toArray()[0]?.drips ?? 0;
  }

  #visitor(ip: string) {
    const { salt } = this.#today();
    return sha256(stringToHex(`${salt} ${ip}`));
  }

  /** The counter and the salt of this day. The first call on a new day deletes everything of the day before. */
  #today() {
    const day = Math.floor(Date.now() / DAY);
    const [row] = this.#sql.exec<{ day: number; salt: string; drips: number }>('SELECT * FROM today').toArray();
    if (row?.day === day) return row;
    const fresh = { day, salt: crypto.randomUUID() + crypto.randomUUID(), drips: 0 };
    this.ctx.storage.transactionSync(() => {
      this.#sql.exec('DELETE FROM visitors');
      this.#sql.exec('DELETE FROM inviters');
      this.#sql.exec('DELETE FROM today');
      this.#sql.exec('INSERT INTO today VALUES (?, ?, 0)', fresh.day, fresh.salt);
    });
    return fresh;
  }

  /** /api/health is open to everyone, so it does not ask the nodes each time. */
  async #ownBalance(wallet: TapWallet) {
    if (!this.#seenBalance || Date.now() - this.#seenBalance.at > BALANCE_MEMORY) {
      this.#seenBalance = { value: await wallet.balance(wallet.address), at: Date.now() };
    }
    return this.#seenBalance.value;
  }
}
