import {
  BaseError,
  createPublicClient,
  fallback,
  http,
  keccak256,
  parseGwei,
  type Address,
  type Hex,
  type PublicClient,
} from 'viem';
import { privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';
import { alreadySent as nodeAlreadySent, shouldThrow } from './nodes';
import type { Settings } from './settings';

/** A plain transfer. A contract that wants to run code when it is paid does not get to use our gas for it. */
const TRANSFER_GAS = 21_000n;
const LOWEST_GAS_PRICE = parseGwei('0.1');
const HIGHEST_GAS_PRICE = parseGwei('5');

export interface Transfer {
  to: Address;
  nonce: number;
  gasPrice: bigint;
}

/** The tap's wallet on the test network. */
export class TapWallet {
  readonly address: Address;
  readonly #account: PrivateKeyAccount;
  readonly #settings: Settings;
  readonly #nodes: PublicClient[];
  readonly #reader: PublicClient;

  constructor(settings: Settings) {
    this.#settings = settings;
    this.#account = privateKeyToAccount(settings.key);
    this.address = this.#account.address;
    const transports = settings.rpcUrls.map((url) => http(url, { retryCount: 0, timeout: 4_000 }));
    this.#nodes = transports.map((transport) => createPublicClient({ transport }));
    this.#reader = createPublicClient({ transport: fallback(transports, { retryCount: 0, shouldThrow }) });
  }

  balance(address: Address) {
    return this.#reader.getBalance({ address });
  }

  /** The number of the next transaction, counting those that are still waiting. */
  nextNonce() {
    return this.#reader.getTransactionCount({ address: this.address, blockTag: 'pending' });
  }

  async gasPrice() {
    const price = await this.#reader.getGasPrice();
    if (price < LOWEST_GAS_PRICE) return LOWEST_GAS_PRICE;
    return price > HIGHEST_GAS_PRICE ? HIGHEST_GAS_PRICE : price;
  }

  /** What one drip takes out of the tap's wallet. */
  cost(gasPrice: bigint) {
    return this.#settings.drip + TRANSFER_GAS * gasPrice;
  }

  async sign({ to, nonce, gasPrice }: Transfer): Promise<{ raw: Hex; hash: Hex }> {
    const raw = await this.#account.signTransaction({
      type: 'legacy',
      chainId: this.#settings.chainId,
      to,
      value: this.#settings.drip,
      gas: TRANSFER_GAS,
      gasPrice,
      nonce,
    });
    return { raw, hash: keccak256(raw) };
  }

  /** Hands the signed transfer to every node at once. One that takes it is enough. */
  async broadcast(raw: Hex, hash: Hex): Promise<boolean> {
    const offer = async (node: PublicClient) => {
      try {
        await node.sendRawTransaction({ serializedTransaction: raw });
      } catch (error) {
        if (!alreadyKnown(error)) throw error;
      }
    };
    try {
      await Promise.any(this.#nodes.map(offer));
      return true;
    } catch (failures) {
      for (const failure of (failures as AggregateError).errors) console.error('Node refused a drip:', brief(failure));
      // A node may have taken it and only its answer got lost.
      return this.#reader.getTransaction({ hash }).then(
        () => true,
        () => false,
      );
    }
  }
}

function alreadyKnown(error: unknown) {
  // One list for the whole project, in nodes.ts: a node that answers "already known" has the transfer.
  return nodeAlreadySent(error);
}

/** Enough to find the fault. The full error of a node call contains the whole request. */
export function brief(error: unknown): string {
  if (error instanceof BaseError) return `${error.shortMessage} ${error.details ?? ''}`.trim().slice(0, 200);
  return error instanceof Error ? error.message.slice(0, 200) : 'unknown error';
}
