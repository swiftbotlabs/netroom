// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {FHE, ebool, euint16, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";

/// @title Netroom: private multilateral netting
/// @notice A group of firms that owe each other money settles every debt at once. Each firm enters what it
/// owes every other member, encrypted. The contract adds up both sides for each firm without reading them,
/// collects one net payment from the firms that owe more than they are owed, and pays one net amount to the
/// others.
///
/// Life of a room:
///   open -> every member submits its row -> every member funds -> settle
///                                       \-> somebody never funds -> unwind (everyone is refunded)
///   A room that did not settle can be run again with `rerun`, leaving members out.
///
/// There is no owner, no upgrade path, no fee and no way to take money out other than `settle`, `unwind`
/// and `claimHeld`, which only ever pay members what is theirs. Tokens sent here by a plain transfer belong
/// to no room and are lost.
///
/// Who can read what: each debt can be read by its two members only. Outsiders, the website and whoever
/// opened the room cannot read any amount. Public: who is in a room, when and how often each member acts,
/// whether the room was called off or run again and, if the room chose it, the two totals and whether it
/// settled. Members also learn whether the room settled, and members that paid in full learn who did not.
/// What people do around a room (wrapping, unwrapping, topping up), or members who pool what they know, can
/// give away more. PRIVACY.md lists every case we know of.
contract Netroom is ZamaBscConfig, ReentrancyGuardTransient {
    // ---------------------------------------------------------------------------------------------
    // Limits
    // ---------------------------------------------------------------------------------------------

    /// @notice With two members each side can work out everything about the other, so three is the least.
    uint256 public constant MIN_MEMBERS = 3;

    /// @notice Bounded by the gas of one `rerun` of a closed room. See test/Limits.t.sol.
    uint256 public constant MAX_MEMBERS = 10;

    /// @notice Totals are only ever published for four members or more. With three, each member could work
    /// out from them what the other two owe each other. In a room of any size, members who hold all seats
    /// but two can do the same if they pool what they know, so publish only among firms you know.
    uint256 public constant MIN_MEMBERS_TO_PUBLISH = 4;

    /// @notice Largest single debt, in token units (about 72 billion USDC). Bigger entries are cut to this.
    /// It keeps every encrypted sum far below 2**64, so a hostile entry cannot wrap a total around.
    uint64 public constant MAX_LINE = 2 ** 56;

    /// @notice Longest time a member's money can wait for the others. After the deadline anyone can end the
    /// room, but somebody has to: nothing happens by itself. Also how long after its deadline a room in which
    /// everybody funded can still be called off, if nobody was able to settle it.
    uint256 public constant MAX_WINDOW = 30 days;

    // ---------------------------------------------------------------------------------------------
    // Storage
    // ---------------------------------------------------------------------------------------------

    enum Stage {
        None,
        Open,
        /// Money was paid out: net amounts if every payment arrived, refunds if one was short.
        Closed,
        /// Somebody never funded, or nobody could settle for 30 days, so everyone who funded was refunded.
        Unwound
    }

    struct Room {
        Stage stage;
        /// Whether the two totals and the outcome become public after closing.
        bool publishTotals;
        /// Whether `recordTotals` has stored them.
        bool recorded;
        uint8 size;
        /// Bit i is set once member i has submitted a row.
        uint16 submitted;
        /// Bit i is set once member i has called `fund`.
        uint16 funded;
        /// Goes up on every submitted row. `fund` names the version it agrees to.
        uint32 version;
        uint64 deadline;
        /// Blocks in which the room opened and closed (or unwound), so apps can find its transactions.
        uint48 openedBlock;
        uint48 closedBlock;
        address opener;
        /// Bit i is set if member i's row was copied from the previous room. Such a row cannot be changed.
        uint16 carried;
        /// The room this one was carried over from, or 0.
        uint256 previous;
        /// The room this one was carried over to, or 0.
        uint256 next;
        /// Hash of the netting agreement or any other reference the members share. Public.
        bytes32 terms;
        /// True if every member's payment arrived in full. Exists once all have funded, and the members can read
        /// it from then on, also before the room closes.
        ebool settledOk;
        /// Everything owed in the room. Only added up if the room publishes totals.
        euint64 gross;
        /// Everything that actually had to be paid in. Only added up if the room publishes totals. After the
        /// first member funds this is that member's own `toPay`; no member can read it from the second on.
        euint64 net;
    }

    /// Everything in a seat is readable by that member only, and by the token where money moved.
    struct Seat {
        /// What the member had to pay in: max(owes - owed, 0).
        euint64 toPay;
        /// What the member is due if the room settles: max(owed - owes, 0).
        euint64 toReceive;
        /// What actually arrived from the member.
        euint64 paidIn;
        /// Whether `paidIn` covers `toPay`.
        ebool ok;
        /// What the room sent the member when it closed or unwound.
        euint64 paidOut;
        /// Set on closing: bit i is 1 if member i paid in full. Always 0 for a member that was short itself.
        /// A member that had nothing to pay counts as having paid in full.
        euint16 whoPaid;
    }

    struct Totals {
        bool settled;
        uint64 gross;
        uint64 net;
    }

    /// @notice The confidential token every room settles in.
    IERC7984 public immutable token;

    /// @notice Number of rooms so far. Room ids start at 1.
    uint256 public roomCount;

    mapping(uint256 roomId => Room) private _rooms;
    mapping(uint256 roomId => address[]) private _members;
    /// One-based seat number, so 0 means "not a member".
    mapping(uint256 roomId => mapping(address member => uint256)) private _seatNumber;
    /// What `debtor` owes `creditor`, by seat. Readable by those two members only.
    mapping(uint256 roomId => mapping(uint256 debtor => mapping(uint256 creditor => euint64))) private _lines;
    mapping(uint256 roomId => mapping(uint256 seat => Seat)) private _seats;
    mapping(uint256 roomId => Totals) private _totals;
    /// Kept on chain because public BSC nodes drop old event logs within hours.
    mapping(address member => uint256[]) private _roomsOf;

    /// @notice Payouts that could not be delivered (for example because the token blocks the member).
    mapping(address member => euint64) private _held;

    // ---------------------------------------------------------------------------------------------
    // Events and errors
    // ---------------------------------------------------------------------------------------------

    event RoomOpened(
        uint256 indexed roomId,
        address indexed opener,
        address[] members,
        uint64 deadline,
        bool publishTotals,
        bytes32 terms
    );
    event RoomCarriedOver(uint256 indexed fromRoomId, uint256 indexed toRoomId);
    event RowSubmitted(uint256 indexed roomId, address indexed member, uint32 version);
    event Funded(uint256 indexed roomId, address indexed member);
    event RoomClosed(uint256 indexed roomId);
    event RoomUnwound(uint256 indexed roomId, address indexed by);
    event TotalsRecorded(uint256 indexed roomId, bool settled, uint64 gross, uint64 net);
    event PayoutHeld(uint256 indexed roomId, address indexed member);
    event HeldClaimed(address indexed member);

    error BadToken();
    error BadSize(uint256 size);
    error BadMember(address member);
    error BadDeadline(uint64 deadline);
    error TooFewToPublish(uint256 size);
    error NotMember(address caller);
    error NotOpen(uint256 roomId);
    error DeadlinePassed(uint64 deadline);
    error RowsAreFrozen();
    error WrongRowLength(uint256 expected, uint256 got);
    error RowsMissing();
    error RowsChanged(uint32 current);
    error NotOperator();
    error NotEveryoneFunded();
    error EveryoneFunded();
    error MembersOnlyUntil(uint64 deadline);
    error StillOpen(uint256 roomId);
    error AlreadyCarriedOver(uint256 toRoomId);
    error CallerNotKept();
    /// This room was called off and was itself a carry-over: carry over from the room before it instead.
    error CarryOverFrom(uint256 roomId);
    error NothingToRecord(uint256 roomId);
    error NothingHeld();
    /// The token refused every payout, for example because it is paused. The room stays as it was.
    error TokenUnavailable();

    constructor(IERC7984 token_) {
        if (address(token_).code.length == 0) revert BadToken();
        token = token_;
    }

    // ---------------------------------------------------------------------------------------------
    // Opening a room and entering debts
    // ---------------------------------------------------------------------------------------------

    /// @notice Opens a room. Anyone may do this for any group: being listed commits a member to nothing.
    /// @param members The firms, in seat order. Three to ten, no repeats.
    /// @param deadline When entering and funding ends. At most 30 days away.
    /// @param publishTotals Whether to make public, after the room closes, how much was owed in total and
    /// how much had to be paid. Needs four members or more. Cannot be changed later.
    /// @param terms A reference the members share, such as the hash of their netting agreement. Public.
    function open(address[] calldata members, uint64 deadline, bool publishTotals, bytes32 terms)
        external
        returns (uint256 roomId)
    {
        return _open(members, deadline, publishTotals, terms);
    }

    /// @notice Enters everything the caller owes the other members, as one encrypted row.
    /// @dev The row has one entry per other member, in seat order, the caller's own seat skipped. Debts of
    /// zero are entered like any other, so the chain does not show whom a member owes. A row can be replaced
    /// until the first member funds; the other side of a debt can keep reading the entry that was replaced.
    /// A row that was carried over by `rerun` stays as it is. Otherwise two members could change what they say
    /// they owe, run the room again and again, and find out from the outcomes how much a third can pay.
    /// A contract can pass handles that it and Netroom may both use, with an empty proof. Zero handles and
    /// amounts that were encrypted on chain from a plain number are public.
    function submit(uint256 roomId, externalEuint64[] calldata row, bytes calldata proof) external {
        Room storage room = _openRoom(roomId);
        uint256 seat = _seatOf(roomId, msg.sender);
        if (block.timestamp >= room.deadline) revert DeadlinePassed(room.deadline);
        if (room.funded != 0 || room.carried & (1 << seat) != 0) revert RowsAreFrozen();
        address[] storage members = _members[roomId];
        uint256 size = members.length;
        if (row.length != size - 1) revert WrongRowLength(size - 1, row.length);

        for (uint256 other; other < size; ++other) {
            if (other == seat) continue;
            euint64 entry = FHE.fromExternal(row[other < seat ? other : other - 1], proof);
            _setLine(roomId, seat, other, FHE.min(entry, MAX_LINE), msg.sender, members[other]);
        }

        room.submitted |= uint16(1 << seat);
        uint32 version = ++room.version;
        emit RowSubmitted(roomId, msg.sender, version);
    }

    // ---------------------------------------------------------------------------------------------
    // Agreeing and paying in
    // ---------------------------------------------------------------------------------------------

    /// @notice Agrees to the rows as they stand and pays in the caller's net debt, if it has one.
    /// @dev Every member calls this, also those who are due money: they pay in an encrypted zero, so the
    /// call does not show who pays and who receives. The caller must first make this contract an operator of
    /// its tokens. If the balance is too small the token moves nothing and the call still succeeds, to keep
    /// that private. The member can read `ok`, top up its balance and call again, as long as nobody has
    /// closed the room. But a second call tells everyone that the first one fell short, so apps should compare
    /// the balance with the net debt before the first call.
    /// @param version The room version whose rows the caller has checked. Reverts if a row changed since.
    function fund(uint256 roomId, uint32 version) external nonReentrant {
        Room storage room = _openRoom(roomId);
        uint256 seat = _seatOf(roomId, msg.sender);
        if (block.timestamp >= room.deadline) revert DeadlinePassed(room.deadline);
        if (room.submitted != _everyone(room.size)) revert RowsMissing();
        if (room.version != version) revert RowsChanged(room.version);
        if (!token.isOperator(msg.sender, address(this))) revert NotOperator();

        Seat storage s = _seats[roomId][seat];
        uint16 bit = uint16(1 << seat);
        bool first = room.funded & bit == 0;
        euint64 missing;
        if (first) {
            room.funded |= bit;
            missing = _computeNet(roomId, room, s, seat);
        } else {
            missing = FHE.sub(s.toPay, s.paidIn);
        }

        FHE.allowTransient(missing, address(token));
        euint64 arrived = token.confidentialTransferFrom(msg.sender, address(this), missing);

        euint64 paidIn = first ? arrived : FHE.add(s.paidIn, arrived);
        s.paidIn = paidIn;
        FHE.allowThis(paidIn);
        FHE.allow(paidIn, msg.sender);

        ebool ok = FHE.eq(paidIn, s.toPay);
        s.ok = ok;
        FHE.allowThis(ok);
        FHE.allow(ok, msg.sender);

        if (room.funded == _everyone(room.size)) _checkEveryone(roomId, room);
        emit Funded(roomId, msg.sender);
    }

    // ---------------------------------------------------------------------------------------------
    // Closing
    // ---------------------------------------------------------------------------------------------

    /// @notice Pays everyone at once. If every payment arrived in full, each member gets what it is due and
    /// every debt in the room is settled. If one was short, each member gets back exactly what it paid in.
    /// @dev The contract does not know which of the two happened: it is decided under encryption. Members
    /// can read `settledOk`. A member may close the room as soon as all have funded; after the deadline
    /// anyone may.
    function settle(uint256 roomId) external nonReentrant {
        Room storage room = _openRoom(roomId);
        if (room.funded != _everyone(room.size)) revert NotEveryoneFunded();
        if (!_mayEnd(roomId, room)) revert MembersOnlyUntil(room.deadline);
        room.stage = Stage.Closed;
        room.closedBlock = uint48(block.number);

        uint256 size = room.size;
        ebool all = room.settledOk;
        _shareWhoPaid(roomId, size);

        bool anySent;
        for (uint256 i; i < size; ++i) {
            Seat storage s = _seats[roomId][i];
            if (_payOut(roomId, s, _members[roomId][i], FHE.select(all, s.toReceive, s.paidIn))) {
                anySent = true;
            }
        }
        if (!anySent) revert TokenUnavailable();

        if (room.publishTotals) {
            euint64 zero = FHE.asEuint64(0);
            room.gross = FHE.select(all, room.gross, zero);
            room.net = FHE.select(all, room.net, zero);
            FHE.makePubliclyDecryptable(all);
            FHE.makePubliclyDecryptable(room.gross);
            FHE.makePubliclyDecryptable(room.net);
        }
        emit RoomClosed(roomId);
    }

    /// @notice Calls the room off and refunds everyone who funded.
    /// @dev A member may do this at any time until the last member has funded, so nobody's money is held
    /// for a room that will not complete. After the deadline anyone may. One member can always stop a room
    /// this way, but never take or trap money.
    ///
    /// Once everybody has funded, the room is there to be settled. Only if nobody managed to do that for
    /// `MAX_WINDOW` after the deadline (say, because Zama lowered the compute limit of a transaction) can it
    /// be called off. Each refund then waits in `claimHeld`, which needs no computation.
    function unwind(uint256 roomId) external nonReentrant {
        Room storage room = _openRoom(roomId);
        bool full = room.funded == _everyone(room.size);
        if (full && block.timestamp < room.deadline + MAX_WINDOW) revert EveryoneFunded();
        if (!_mayEnd(roomId, room)) revert MembersOnlyUntil(room.deadline);
        _unwind(roomId, room, full);
    }

    /// @notice Starts again after a room that did not settle, leaving out the members who held it up. The
    /// others do not have to enter anything again.
    /// @dev Any member that is kept may call it. Debts between kept members are copied as they are, still
    /// encrypted, and cannot be changed. If the old room did settle after all, the copies are zero, so nothing
    /// can be settled twice. Members still have to agree by funding the new room.
    ///
    /// A room has one carry-over at a time. If that one is still waiting for members to fund, a caller who may
    /// call it off replaces it in the same step. Doing this in two steps would let a member who was left out
    /// take the place in between, again and again. Once a carry-over has closed, settled or not, the old room
    /// cannot be run again: carry over from the newer room, or open a new one.
    ///
    /// The public sees who was left out, and will guess that the old room failed because of them. It is no
    /// proof: a room that settled can be run again too. Members who mind can open an unrelated room instead.
    /// A room that publishes its totals keeps doing so while it has four members or more, and the totals are
    /// then about the smaller group, so apps should show who is left before a member funds.
    /// @param keep Bit i keeps the member in seat i.
    function rerun(uint256 roomId, uint256 keep, uint64 deadline)
        external
        nonReentrant
        returns (uint256 newRoomId)
    {
        Room storage old = _rooms[roomId];
        if (old.stage != Stage.Closed && old.stage != Stage.Unwound) revert StillOpen(roomId);
        if (old.stage == Stage.Unwound && old.previous != 0) revert CarryOverFrom(old.previous);
        uint256 seat = _seatOf(roomId, msg.sender);
        if (keep & (1 << seat) == 0) revert CallerNotKept();
        uint256 next = old.next;
        if (next != 0) {
            Room storage waiting = _rooms[next];
            if (
                waiting.stage != Stage.Open || waiting.funded == _everyone(waiting.size)
                    || !_mayEnd(next, waiting)
            ) revert AlreadyCarriedOver(next);
            _unwind(next, waiting, false);
        }

        uint256[] memory seats = _seatsIn(keep, old.size);
        address[] memory members = new address[](seats.length);
        for (uint256 i; i < seats.length; ++i) {
            members[i] = _members[roomId][seats[i]];
        }

        newRoomId = _open(
            members, deadline, old.publishTotals && members.length >= MIN_MEMBERS_TO_PUBLISH, old.terms
        );
        old.next = newRoomId;
        _rooms[newRoomId].previous = roomId;
        emit RoomCarriedOver(roomId, newRoomId);

        _copyLines(roomId, newRoomId, seats, members);
    }

    /// @notice Stores the published totals of a room, checked against the signatures of Zama's key network.
    /// @dev Anyone may call this. The values come from a public decryption of the handles in the room.
    function recordTotals(uint256 roomId, bool settled, uint64 gross, uint64 net, bytes calldata proof)
        external
    {
        Room storage room = _rooms[roomId];
        if (room.stage != Stage.Closed || !room.publishTotals || room.recorded) {
            revert NothingToRecord(roomId);
        }
        bytes32[] memory handles = new bytes32[](3);
        handles[0] = FHE.toBytes32(room.settledOk);
        handles[1] = FHE.toBytes32(room.gross);
        handles[2] = FHE.toBytes32(room.net);
        FHE.checkSignatures(handles, abi.encode(settled, gross, net), proof);
        room.recorded = true;
        _totals[roomId] = Totals({settled: settled, gross: gross, net: net});
        emit TotalsRecorded(roomId, settled, gross, net);
    }

    /// @notice Pays out what could not be delivered to `member` before. Anyone may call it, so a member that
    /// is a contract without a way to call this is not stuck. The money only ever goes to the member itself.
    function claimHeld(address member) external nonReentrant {
        euint64 amount = _held[member];
        if (!FHE.isInitialized(amount)) revert NothingHeld();
        _held[member] = euint64.wrap(0);
        FHE.allowTransient(amount, address(token));
        token.confidentialTransfer(member, amount);
        emit HeldClaimed(member);
    }

    // ---------------------------------------------------------------------------------------------
    // Reading
    // ---------------------------------------------------------------------------------------------

    /// @notice The room's public facts and encrypted totals.
    function getRoom(uint256 roomId) external view returns (Room memory) {
        return _rooms[roomId];
    }

    /// @notice The members, in seat order.
    function getMembers(uint256 roomId) external view returns (address[] memory) {
        return _members[roomId];
    }

    /// @notice One member's encrypted results.
    function getSeat(uint256 roomId, uint256 seat) external view returns (Seat memory) {
        return _seats[roomId][seat];
    }

    /// @notice Every encrypted debt, row by row: entry `debtor * size + creditor`. Zero handles are empty.
    function getLines(uint256 roomId) external view returns (euint64[] memory lines) {
        uint256 size = _members[roomId].length;
        lines = new euint64[](size * size);
        for (uint256 d; d < size; ++d) {
            for (uint256 c; c < size; ++c) {
                lines[d * size + c] = _lines[roomId][d][c];
            }
        }
    }

    /// @notice The recorded totals. All zero until `recordTotals` succeeds; check `getRoom().recorded`.
    function getTotals(uint256 roomId) external view returns (Totals memory) {
        return _totals[roomId];
    }

    /// @notice The member's seat, starting at 0. Reverts for anyone else.
    function seatOf(uint256 roomId, address member) external view returns (uint256) {
        return _seatOf(roomId, member);
    }

    /// @notice Rooms that list `member`, newest first. Anyone can list anyone, so being here proves nothing.
    function getRoomsOf(address member, uint256 skip, uint256 max)
        external
        view
        returns (uint256[] memory ids)
    {
        uint256[] storage all = _roomsOf[member];
        uint256 left = all.length > skip ? all.length - skip : 0;
        ids = new uint256[](left < max ? left : max);
        for (uint256 i; i < ids.length; ++i) {
            ids[i] = all[left - 1 - i];
        }
    }

    /// @notice The encrypted amount waiting for `member` in `claimHeld`.
    function heldFor(address member) external view returns (euint64) {
        return _held[member];
    }

    // ---------------------------------------------------------------------------------------------
    // Internals
    // ---------------------------------------------------------------------------------------------

    function _open(address[] memory members, uint64 deadline, bool publishTotals, bytes32 terms)
        private
        returns (uint256 roomId)
    {
        uint256 size = members.length;
        if (size < MIN_MEMBERS || size > MAX_MEMBERS) revert BadSize(size);
        if (deadline <= block.timestamp || deadline > block.timestamp + MAX_WINDOW) {
            revert BadDeadline(deadline);
        }
        if (publishTotals && size < MIN_MEMBERS_TO_PUBLISH) revert TooFewToPublish(size);

        roomId = ++roomCount;
        for (uint256 i; i < size; ++i) {
            address m = members[i];
            if (m == address(0) || m == address(this) || m == address(token) || _seatNumber[roomId][m] != 0) {
                revert BadMember(m);
            }
            _seatNumber[roomId][m] = i + 1;
            _roomsOf[m].push(roomId);
        }
        _members[roomId] = members;

        Room storage room = _rooms[roomId];
        room.stage = Stage.Open;
        room.publishTotals = publishTotals;
        room.size = uint8(size);
        room.deadline = deadline;
        room.openedBlock = uint48(block.number);
        room.opener = msg.sender;
        room.terms = terms;
        emit RoomOpened(roomId, msg.sender, members, deadline, publishTotals, terms);
    }

    /// @dev Adds up both sides of the member's book and keeps the difference. Returns what it must pay in.
    function _computeNet(uint256 roomId, Room storage room, Seat storage s, uint256 seat)
        private
        returns (euint64 toPay)
    {
        uint256 size = room.size;
        euint64[] memory row = new euint64[](size - 1);
        euint64[] memory column = new euint64[](size - 1);
        for (uint256 other; other < size; ++other) {
            if (other == seat) continue;
            uint256 k = other < seat ? other : other - 1;
            row[k] = _lines[roomId][seat][other];
            column[k] = _lines[roomId][other][seat];
        }
        euint64 owes = FHE.sum(row);
        euint64 owed = FHE.sum(column);

        // Both differences are taken from the larger side, so neither can go below zero.
        euint64 larger = FHE.max(owes, owed);
        toPay = FHE.sub(larger, owed);
        euint64 toReceive = FHE.sub(larger, owes);

        s.toPay = toPay;
        s.toReceive = toReceive;
        FHE.allowThis(toPay);
        FHE.allow(toPay, msg.sender);
        FHE.allowThis(toReceive);
        FHE.allow(toReceive, msg.sender);

        if (!room.publishTotals) return toPay;
        room.gross = FHE.isInitialized(room.gross) ? FHE.add(room.gross, owes) : owes;
        room.net = FHE.isInitialized(room.net) ? FHE.add(room.net, toPay) : toPay;
        FHE.allowThis(room.gross);
        FHE.allowThis(room.net);
    }

    /// @dev Members may end a room at any time, anyone else once its deadline has passed.
    function _mayEnd(uint256 roomId, Room storage room) private view returns (bool) {
        return _seatNumber[roomId][msg.sender] != 0 || block.timestamp >= room.deadline;
    }

    function _unwind(uint256 roomId, Room storage room, bool hold) private {
        room.stage = Stage.Unwound;
        room.closedBlock = uint48(block.number);
        // The room before this one can be run again. Otherwise a member who holds things up could use up that
        // room's only `rerun` and call the new room off.
        if (room.previous != 0) _rooms[room.previous].next = 0;

        uint256 size = room.size;
        for (uint256 i; i < size; ++i) {
            if (room.funded & (1 << i) == 0) continue;
            Seat storage s = _seats[roomId][i];
            address member = _members[roomId][i];
            if (hold) _hold(roomId, member, s.paidIn);
            else _payOut(roomId, s, member, s.paidIn);
        }
        emit RoomUnwound(roomId, msg.sender);
    }

    /// @dev Sends `amount`. If the token refuses this member, the amount is kept for `claimHeld` so that one
    /// blocked member cannot stop the others from being paid. Returns whether it was sent.
    function _payOut(uint256 roomId, Seat storage s, address member, euint64 amount) private returns (bool) {
        FHE.allowTransient(amount, address(token));
        try token.confidentialTransfer(member, amount) returns (euint64 sent) {
            s.paidOut = sent;
            return true;
        } catch (bytes memory reason) {
            // Running out of FHE compute is the caller's doing, not the member's. Without this check a
            // caller could use up the transaction's compute first and turn every payout into a held one.
            if (_isComputeLimit(reason)) {
                assembly ("memory-safe") {
                    revert(add(reason, 32), mload(reason))
                }
            }
            _hold(roomId, member, amount);
            return false;
        }
    }

    function _hold(uint256 roomId, address member, euint64 amount) private {
        euint64 held = _held[member];
        held = FHE.isInitialized(held) ? FHE.add(held, amount) : amount;
        _held[member] = held;
        FHE.allowThis(held);
        FHE.allow(held, member);
        emit PayoutHeld(roomId, member);
    }

    /// @dev Whether a call failed because the transaction ran over one of the HCULimit contract's limits.
    function _isComputeLimit(bytes memory reason) private pure returns (bool) {
        if (reason.length != 4) return false;
        bytes4 selector = bytes4(reason);
        return selector == bytes4(keccak256("HCUTransactionLimitExceeded()"))
            || selector == bytes4(keccak256("HCUTransactionDepthLimitExceeded()"))
            || selector == bytes4(keccak256("HCUBlockLimitExceeded()"));
    }

    function _copyLines(uint256 fromId, uint256 toId, uint256[] memory seats, address[] memory members)
        private
    {
        Room storage old = _rooms[fromId];
        bool closed = old.stage == Stage.Closed;
        ebool settledOk = old.settledOk;
        euint64 zero = closed ? FHE.asEuint64(0) : euint64.wrap(0);
        uint16 submitted;
        for (uint256 d; d < seats.length; ++d) {
            if (old.submitted & (1 << seats[d]) == 0) continue;
            submitted |= uint16(1 << d);
            for (uint256 c; c < seats.length; ++c) {
                if (c == d) continue;
                euint64 line = _lines[fromId][seats[d]][seats[c]];
                if (closed) {
                    _setLine(toId, d, c, FHE.select(settledOk, zero, line), members[d], members[c]);
                } else {
                    // The same ciphertext, which both members can already read.
                    _lines[toId][d][c] = line;
                }
            }
        }
        _rooms[toId].submitted = submitted;
        _rooms[toId].carried = submitted;
        _rooms[toId].version = 1;
    }

    function _setLine(uint256 roomId, uint256 d, uint256 c, euint64 line, address debtor, address creditor)
        private
    {
        _lines[roomId][d][c] = line;
        FHE.allowThis(line);
        FHE.allow(line, debtor);
        FHE.allow(line, creditor);
    }

    /// @dev Works out whether everybody has paid in full, once everybody has funded.
    function _checkEveryone(uint256 roomId, Room storage room) private {
        ebool all = _seats[roomId][0].ok;
        for (uint256 i = 1; i < room.size; ++i) {
            all = FHE.and(all, _seats[roomId][i].ok);
        }
        room.settledOk = all;
        FHE.allowThis(all);
        _allowMembers(roomId, all);
    }

    /// @dev Tells each member that paid in full which others did, so they know whom to leave out next time.
    function _shareWhoPaid(uint256 roomId, uint256 size) private {
        euint16 none = FHE.asEuint16(0);
        euint16[] memory bits = new euint16[](size);
        for (uint256 i; i < size; ++i) {
            bits[i] = FHE.select(_seats[roomId][i].ok, FHE.asEuint16(uint16(1 << i)), none);
        }
        euint16 paid = FHE.sum(bits);
        for (uint256 i; i < size; ++i) {
            Seat storage s = _seats[roomId][i];
            euint16 visible = FHE.select(s.ok, paid, none);
            s.whoPaid = visible;
            // A member can only open a value through a contract that holds a right to it as well.
            FHE.allowThis(visible);
            FHE.allow(visible, _members[roomId][i]);
        }
    }

    function _allowMembers(uint256 roomId, ebool value) private {
        address[] storage members = _members[roomId];
        uint256 size = members.length;
        for (uint256 i; i < size; ++i) {
            FHE.allow(value, members[i]);
        }
    }

    function _openRoom(uint256 roomId) private view returns (Room storage room) {
        room = _rooms[roomId];
        if (room.stage != Stage.Open) revert NotOpen(roomId);
    }

    function _seatOf(uint256 roomId, address member) private view returns (uint256) {
        uint256 number = _seatNumber[roomId][member];
        if (number == 0) revert NotMember(member);
        return number - 1;
    }

    function _seatsIn(uint256 keep, uint256 size) private pure returns (uint256[] memory seats) {
        uint256 count;
        for (uint256 i; i < size; ++i) {
            if (keep & (1 << i) != 0) ++count;
        }
        seats = new uint256[](count);
        uint256 k;
        for (uint256 i; i < size; ++i) {
            if (keep & (1 << i) != 0) seats[k++] = i;
        }
    }

    function _everyone(uint256 size) private pure returns (uint16) {
        return uint16((1 << size) - 1);
    }
}
