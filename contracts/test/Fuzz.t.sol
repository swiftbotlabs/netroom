// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {euint64, externalEuint64} from "encrypted-types/EncryptedTypes.sol";
import {Base} from "./Base.t.sol";
import {Netroom} from "../src/Netroom.sol";

/// Draws as many random numbers as a test needs from one fuzzed seed.
struct Dice {
    uint256 state;
}

library Roll {
    /// A number from 0 to sides - 1.
    function roll(Dice memory d, uint256 sides) internal pure returns (uint256) {
        d.state = uint256(keccak256(abi.encode(d.state)));
        return d.state % sides;
    }

    /// The numbers 0 to n - 1 in random order.
    function shuffle(Dice memory d, uint256 n) internal pure returns (uint256[] memory order) {
        order = new uint256[](n);
        for (uint256 i; i < n; ++i) {
            uint256 j = roll(d, i + 1);
            order[i] = order[j];
            order[j] = i;
        }
    }
}

/// Random rooms, checked against plain arithmetic on the same debts. The second half runs many rooms at once
/// and checks after every step that Netroom holds exactly what it owes.
contract FuzzTest is Base {
    using Roll for Dice;

    uint64 internal constant MAX_LINE = 2 ** 56;

    /// What each firm was given over the whole test.
    uint256[] internal given;

    function setUp() public override {
        super.setUp();
        deal(address(usdc), address(this), type(uint64).max);
    }

    /// forge-config: default.fuzz.runs = 64
    function testFuzz_everyoneGetsExactlyItsNetOrIsMadeWhole(uint256 seed) public {
        Dice memory dice = Dice(seed);
        uint256 n = 3 + dice.roll(8);
        uint64[][] memory m = _randomMatrix(dice, n);
        _randomBalances(dice, m);
        uint256 id = _open(n, n >= 4 && dice.roll(2) == 0);

        _submitInRandomOrder(dice, id, m);
        _cut(m);
        bool everyoneFunded = _fundInRandomOrder(dice, id, m);
        bool shouldSettle = everyoneFunded && _everyoneCouldPay(m);

        if (dice.roll(2) == 0) vm.warp(block.timestamp + 2 days);
        bool late = block.timestamp >= netroom.getRoom(id).deadline;
        vm.prank(late && dice.roll(2) == 0 ? stranger : firms[dice.roll(n)]);
        if (everyoneFunded) netroom.settle(id);
        else netroom.unwind(id);

        uint256 total;
        uint256 totalGiven;
        for (uint256 i; i < n; ++i) {
            (uint256 toPay, uint256 toReceive) = _net(m, i);
            uint256 expected = shouldSettle ? given[i] + toReceive - toPay : given[i];
            assertEq(_balance(firms[i]), expected, "exactly its net, or made whole");
            total += _balance(firms[i]);
            totalGiven += given[i];
        }
        assertEq(total, totalGiven, "no money appears or disappears");
        assertEq(_balance(address(netroom)), 0, "nothing stays behind");
        if (everyoneFunded) _checkOutcome(id, m, shouldSettle);
    }

    /// forge-config: default.fuzz.runs = 32
    function testFuzz_rerunSettlesTheDebtsBetweenThoseWhoAreLeft(uint256 seed) public {
        Dice memory dice = Dice(seed);
        uint256 n = 4 + dice.roll(7);
        uint64[][] memory m = _randomMatrix(dice, n);
        _randomBalances(dice, m);
        uint256 first = _open(n, false);
        _submitInRandomOrder(dice, first, m);
        _cut(m);
        bool everyoneFunded = _fundInRandomOrder(dice, first, m);
        bool settled = everyoneFunded && _everyoneCouldPay(m);
        vm.prank(firms[dice.roll(n)]);
        if (everyoneFunded) netroom.settle(first);
        else netroom.unwind(first);

        // Keep three or more at random, then give everybody enough for the second run.
        uint256[] memory order = dice.shuffle(n);
        uint256 kept = 3 + dice.roll(n - 2);
        uint256 keep;
        for (uint256 k; k < kept; ++k) {
            keep |= 1 << order[k];
        }
        vm.prank(firms[order[0]]);
        uint256 second = netroom.rerun(first, keep, uint64(block.timestamp + 1 days));
        for (uint256 i; i < n; ++i) {
            if (keep & (1 << i) != 0) _giveMore(i, 9 * uint256(MAX_LINE));
        }
        // In the plain numbers, a debt that was settled or that involves somebody left out is gone.
        for (uint256 d; d < n; ++d) {
            for (uint256 c; c < n; ++c) {
                if (settled || keep & (1 << d) == 0 || keep & (1 << c) == 0) m[d][c] = 0;
            }
        }
        uint256[] memory before = new uint256[](n);
        for (uint256 i; i < n; ++i) {
            before[i] = _balance(firms[i]);
        }
        for (uint256 i; i < n; ++i) {
            if (keep & (1 << i) != 0) _fund(second, i);
        }
        vm.prank(firms[order[1]]);
        netroom.settle(second);
        assertTrue(plaintextOf(netroom.getRoom(second).settledOk));
        for (uint256 i; i < n; ++i) {
            (uint256 toPay, uint256 toReceive) = _net(m, i);
            assertEq(_balance(firms[i]), before[i] + toReceive - toPay);
        }
        assertEq(_balance(address(netroom)), 0);
    }

    /// The token refuses one firm at the moment of closing. That firm's share waits in Netroom, to the unit, and
    /// everybody else is paid as usual.
    /// forge-config: default.fuzz.runs = 32
    function testFuzz_aBlockedFirmGetsItsExactShareLater(uint256 seed) public {
        Dice memory dice = Dice(seed);
        uint256 n = 3 + dice.roll(4);
        uint64[][] memory m = _randomMatrix(dice, n);
        _randomBalances(dice, m);
        uint256 id = _open(n, false);
        _submitInRandomOrder(dice, id, m);
        _cut(m);
        bool everyoneFunded = _fundInRandomOrder(dice, id, m);
        bool settled = everyoneFunded && _everyoneCouldPay(m);
        uint256 blocked = dice.roll(n);
        uint256 funded = netroom.getRoom(id).funded;
        cusdc.setBlocked(firms[blocked], true);
        vm.prank(firms[dice.roll(n)]);
        if (everyoneFunded) netroom.settle(id);
        else netroom.unwind(id);

        for (uint256 i; i < n; ++i) {
            (uint256 toPay, uint256 toReceive) = _net(m, i);
            uint256 end = settled ? given[i] + toReceive - toPay : given[i];
            assertEq(uint256(_balance(firms[i])) + _held(firms[i]), end, "account and held money");
            if (i != blocked) {
                assertEq(euint64.unwrap(netroom.heldFor(firms[i])), 0, "held for the wrong one");
            }
        }
        assertEq(_balance(address(netroom)), _held(firms[blocked]), "nothing else stays behind");
        cusdc.setBlocked(firms[blocked], false);
        if (funded & (1 << blocked) == 0) return; // it never funded, so nothing was sent to it
        vm.prank(firms[blocked]);
        netroom.claimHeld(firms[blocked]);
        assertEq(_balance(address(netroom)), 0);
    }

    // --- random rooms ---

    /// A third of the debts are zero, some sit right at MAX_LINE or far above it, the rest are ordinary.
    function _randomMatrix(Dice memory dice, uint256 n) internal pure returns (uint64[][] memory m) {
        m = _matrix(n);
        uint256 hugeOutOf = dice.roll(3) == 0 ? 6 : type(uint256).max; // one room in three has huge debts
        for (uint256 i; i < n; ++i) {
            for (uint256 j; j < n; ++j) {
                if (i == j || dice.roll(3) == 0) continue;
                if (dice.roll(hugeOutOf) == 0) {
                    uint256 kind = dice.roll(4);
                    m[i][j] = kind == 3 ? type(uint64).max : uint64(MAX_LINE - 1 + kind);
                } else {
                    m[i][j] = uint64(dice.roll(1_000_000 * USD));
                }
            }
        }
    }

    /// The plain version of what the contract does with a huge entry.
    function _cut(uint64[][] memory m) internal pure {
        for (uint256 i; i < m.length; ++i) {
            for (uint256 j; j < m.length; ++j) {
                if (m[i][j] > MAX_LINE) m[i][j] = MAX_LINE;
            }
        }
    }

    /// In half the rooms everyone has enough. In the others some have exactly enough, one unit too little,
    /// or nothing at all.
    function _randomBalances(Dice memory dice, uint64[][] memory rows) internal {
        uint64[][] memory m = _matrix(rows.length);
        for (uint256 i; i < rows.length; ++i) {
            for (uint256 j; j < rows.length; ++j) {
                m[i][j] = rows[i][j];
            }
        }
        _cut(m);
        bool rich = dice.roll(2) == 0;
        for (uint256 i; i < m.length; ++i) {
            given.push(0);
            _approve(i);
            (uint256 toPay,) = _net(m, i);
            uint256 kind = rich ? dice.roll(2) : dice.roll(5);
            if (kind == 0) _giveMore(i, toPay + dice.roll(1_000 * USD));
            else if (kind == 1 || kind == 2) _giveMore(i, toPay);
            else if (kind == 3 && toPay > 0) _giveMore(i, toPay - 1);
        }
    }

    function _giveMore(uint256 i, uint256 amount) internal {
        given[i] += amount;
        usdc.transfer(firms[i], amount);
        vm.startPrank(firms[i]);
        usdc.approve(address(cusdc), amount);
        cusdc.wrap(firms[i], amount);
        vm.stopPrank();
    }

    /// Everybody submits, some of them a wrong row first.
    function _submitInRandomOrder(Dice memory dice, uint256 id, uint64[][] memory m) internal {
        uint256 n = m.length;
        uint256[] memory order = dice.shuffle(n);
        for (uint256 k; k < n; ++k) {
            if (dice.roll(4) == 0) _submit(id, _randomMatrix(dice, n), order[k]);
        }
        order = dice.shuffle(n);
        for (uint256 k; k < n; ++k) {
            _submit(id, m, order[k]);
        }
    }

    /// Firms fund in random order. Some that are short get money and fund again, and in one room in four
    /// somebody never turns up. Returns whether everybody did.
    function _fundInRandomOrder(Dice memory dice, uint256 id, uint64[][] memory m) internal returns (bool) {
        uint256 n = m.length;
        uint256[] memory order = dice.shuffle(n);
        uint256 funders = dice.roll(4) == 0 ? dice.roll(n) : n;
        for (uint256 k; k < funders; ++k) {
            _fund(id, order[k]);
        }
        for (uint256 k; k < funders; ++k) {
            uint256 i = order[k];
            (uint256 toPay,) = _net(m, i);
            if (given[i] < toPay && dice.roll(2) == 0) {
                _giveMore(i, toPay - given[i] + dice.roll(5));
                _fund(id, i);
            } else if (dice.roll(4) == 0) {
                _fund(id, i); // calling again without need changes nothing
            }
        }
        return funders == n;
    }

    function _everyoneCouldPay(uint64[][] memory m) internal view returns (bool) {
        for (uint256 i; i < m.length; ++i) {
            (uint256 toPay,) = _net(m, i);
            if (given[i] < toPay) return false;
        }
        return true;
    }

    /// The encrypted outcome, what each member learns about the others and, if the room publishes, the totals.
    function _checkOutcome(uint256 id, uint64[][] memory m, bool shouldSettle) internal {
        assertEq(_settled(id), shouldSettle);
        uint256 paid;
        for (uint256 i; i < m.length; ++i) {
            (uint256 toPay,) = _net(m, i);
            if (given[i] >= toPay) paid |= 1 << i;
        }
        for (uint256 i; i < m.length; ++i) {
            bool couldPay = paid & (1 << i) != 0;
            assertEq(plaintextOf(netroom.getSeat(id, i).ok), couldPay, "ok");
            assertEq(plaintextOf(netroom.getSeat(id, i).whoPaid), couldPay ? paid : 0, "whoPaid");
        }
        if (!netroom.getRoom(id).publishTotals) {
            assertEq(euint64.unwrap(netroom.getRoom(id).gross), 0);
            assertEq(euint64.unwrap(netroom.getRoom(id).net), 0);
            return;
        }
        (bool ok, uint64 gross, uint64 net, bytes memory proof) = _publicTotals(id);
        (uint256 wantGross, uint256 wantNet) = _totalsOf(m);
        assertEq(ok, shouldSettle);
        assertEq(gross, shouldSettle ? wantGross : 0);
        assertEq(net, shouldSettle ? wantNet : 0);
        netroom.recordTotals(id, ok, gross, net, proof);
    }
}

/// Runs several rooms at once with five firms and keeps a plain copy of the books next to the contract.
/// Actions that cannot apply right now do nothing, so a random sequence never stops early. The invariant test
/// inherits this and targets itself, because the local FHE stack can only be set up by one contract.
abstract contract RoomRunner is Base {
    using Roll for Dice;

    uint256 internal constant FIRMS = 5;
    uint256 internal constant MAX_ROOMS_OPEN = 5;

    /// The plain copy of one room. Everything is by seat.
    struct Copy {
        uint256[] who;
        uint64[][] owes;
        uint256[] paid;
        uint256 submitted;
        uint256 carried;
        uint256 funded;
        uint256 deadline;
        uint256 previous;
        uint256 next;
        bool open;
        bool settled;
        bool unwound;
    }

    mapping(uint256 id => Copy) internal rooms;
    /// Tokens in the firm's own account.
    uint256[FIRMS] internal wallet;
    /// Payouts the token refused.
    uint256[FIRMS] internal held;
    /// What the firm got from outside, and what it sent elsewhere.
    uint256[FIRMS] internal start;
    uint256[FIRMS] internal spent;
    /// Net amounts of the rooms that settled.
    uint256[FIRMS] internal owedNet;
    uint256[FIRMS] internal dueNet;

    uint256 internal settledRooms;
    uint256 internal refundedRooms;
    uint256 internal unwoundRooms;
    uint256 internal reruns;
    uint256 internal replaced;
    uint256 internal heldPayouts;
    uint256 internal claims;

    // --- actions ---

    function openRoom(uint256 seed) public {
        if (_openRooms() >= MAX_ROOMS_OPEN) return;
        Dice memory dice = Dice(seed);
        uint256[] memory order = dice.shuffle(FIRMS);
        uint256 n = 3 + dice.roll(FIRMS - 2);
        address[] memory members = new address[](n);
        uint64 deadline = uint64(block.timestamp + 1 hours + dice.roll(5 days));
        uint256 id = netroom.open(_pickMembers(order, members), deadline, n >= 4 && dice.roll(2) == 0, "");
        Copy storage room = rooms[id];
        room.owes = _matrix(n);
        room.paid = new uint256[](n);
        room.deadline = deadline;
        room.open = true;
        for (uint256 k; k < n; ++k) {
            room.who.push(order[k]);
        }
    }

    function submitRow(uint256 seed) public {
        Dice memory dice = Dice(seed);
        uint256 id = _pick(dice, _canSubmit);
        if (id == 0) return;
        uint256 seat = dice.roll(rooms[id].who.length);
        if (rooms[id].carried & (1 << seat) == 0) return _submitRow(dice, id, seat);
        // A row that was carried over stays as it is.
        (externalEuint64[] memory h, bytes memory p) =
            _encryptRow(new uint64[](rooms[id].who.length - 1), firms[rooms[id].who[seat]]);
        vm.expectRevert(Netroom.RowsAreFrozen.selector);
        vm.prank(firms[rooms[id].who[seat]]);
        netroom.submit(id, h, p);
    }

    /// Fills in all the rows that are missing, so that many rooms get as far as funding.
    function submitMissingRows(uint256 seed) public {
        Dice memory dice = Dice(seed);
        uint256 id = _pick(dice, _canSubmit);
        if (id == 0) return;
        for (uint256 seat; seat < rooms[id].who.length; ++seat) {
            if (rooms[id].submitted & (1 << seat) == 0) _submitRow(dice, id, seat);
        }
    }

    function fundOne(uint256 seed) public {
        Dice memory dice = Dice(seed);
        uint256 id = _pick(dice, _canFund);
        if (id != 0) _fundSeat(id, dice.roll(rooms[id].who.length));
    }

    function fundEveryone(uint256 seed) public {
        Dice memory dice = Dice(seed);
        uint256 id = _pick(dice, _awaitsFunds);
        if (id == 0) return;
        for (uint256 seat; seat < rooms[id].who.length; ++seat) {
            _fundSeat(id, seat);
        }
    }

    function topUp(uint256 seed) public {
        Dice memory dice = Dice(seed);
        uint256 i = dice.roll(FIRMS);
        if (cusdc.blocked(firms[i])) return;
        uint64 amount = uint64(1 + dice.roll(40_000 * USD));
        _give(firms[i], amount);
        wallet[i] += amount;
        start[i] += amount;
    }

    /// The firm spends money elsewhere, which can leave it short.
    function spend(uint256 seed) public {
        Dice memory dice = Dice(seed);
        uint256 i = dice.roll(FIRMS);
        if (wallet[i] == 0 || cusdc.blocked(firms[i])) return;
        uint256 amount = dice.roll(2) == 0 ? wallet[i] : 1 + dice.roll(wallet[i]);
        (externalEuint64 h, bytes memory p) = encryptUint64(uint64(amount), address(cusdc), firms[i]);
        vm.prank(firms[i]);
        cusdc.confidentialTransfer(stranger, h, p);
        wallet[i] -= amount;
        spent[i] += amount;
    }

    function settleRoom(uint256 seed) public {
        Dice memory dice = Dice(seed);
        uint256 id = _pick(dice, _canSettle);
        if (id == 0) return;
        Copy storage room = rooms[id];
        uint256 n = room.who.length;
        bool ok = true;
        for (uint256 seat; seat < n; ++seat) {
            (uint256 toPay,) = _net(room.owes, seat);
            if (room.paid[seat] != toPay) ok = false;
        }
        uint256[] memory amounts = new uint256[](n);
        for (uint256 seat; seat < n; ++seat) {
            (uint256 toPay, uint256 toReceive) = _net(room.owes, seat);
            amounts[seat] = ok ? toReceive : room.paid[seat];
            if (ok && !_allBlocked(id)) {
                owedNet[room.who[seat]] += toPay;
                dueNet[room.who[seat]] += toReceive;
            }
        }
        if (_allBlocked(id)) {
            // The token refuses everybody, so the room has to stay as it is.
            vm.expectRevert(Netroom.TokenUnavailable.selector);
            vm.prank(firms[room.who[0]]);
            netroom.settle(id);
            return;
        }
        _close(dice, id, abi.encodeCall(Netroom.settle, (id)), amounts);
        room.settled = ok;
        if (ok) ++settledRooms;
        else ++refundedRooms;
    }

    /// Two times in three nobody does, or hardly any room would ever get to settle.
    function unwindRoom(uint256 seed) public {
        Dice memory dice = Dice(seed);
        if (dice.roll(3) != 0) return;
        uint256 id = _pick(dice, _canUnwind);
        if (id == 0) return;
        _close(dice, id, abi.encodeCall(Netroom.unwind, (id)), rooms[id].paid);
        rooms[id].unwound = true;
        // The room before it may be carried over again.
        rooms[rooms[id].previous].next = 0;
        ++unwoundRooms;
    }

    /// Runs a room again. If it was carried over before and that room still waits for money, a member of that
    /// room (or anyone, after its deadline) replaces it, and those who paid into it are refunded.
    function rerunRoom(uint256 seed) public {
        if (_openRooms() >= MAX_ROOMS_OPEN) return;
        Dice memory dice = Dice(seed);
        uint256 id = _pick(dice, _canRerun);
        if (id == 0) return;
        Copy storage old = rooms[id];
        assertEq(netroom.getRoom(id).next, old.next);
        uint256 n = old.who.length;
        uint256[] memory order = dice.shuffle(n);
        uint256 kept = 3 + dice.roll(n - 2);
        uint256 keep;
        for (uint256 k; k < kept; ++k) {
            keep |= 1 << order[k];
        }
        uint64 deadline = uint64(block.timestamp + 1 hours + dice.roll(5 days));
        uint256 waiting = old.next;
        if (waiting != 0) {
            bool may = block.timestamp >= rooms[waiting].deadline;
            for (uint256 seat; seat < rooms[waiting].who.length; ++seat) {
                if (rooms[waiting].who[seat] == old.who[order[0]]) may = true;
            }
            if (!may) {
                vm.expectRevert(abi.encodeWithSelector(Netroom.AlreadyCarriedOver.selector, waiting));
                vm.prank(firms[old.who[order[0]]]);
                netroom.rerun(id, keep, deadline);
                return;
            }
            rooms[waiting].open = false;
            rooms[waiting].unwound = true;
            _payBack(waiting, rooms[waiting].paid);
            ++replaced;
        }
        vm.prank(firms[old.who[order[0]]]);
        uint256 next = netroom.rerun(id, keep, deadline);
        old.next = next;
        ++reruns;

        Copy storage room = rooms[next];
        room.previous = id;
        room.owes = _matrix(kept);
        room.paid = new uint256[](kept);
        room.deadline = deadline;
        room.open = true;
        uint256[] memory seats = new uint256[](kept);
        uint256 s;
        for (uint256 seat; seat < n; ++seat) {
            if (keep & (1 << seat) == 0) continue;
            room.who.push(old.who[seat]);
            if (old.submitted & (1 << seat) != 0) room.submitted |= 1 << s;
            room.carried = room.submitted;
            seats[s++] = seat;
        }
        for (uint256 d; d < kept; ++d) {
            for (uint256 c; c < kept; ++c) {
                room.owes[d][c] = old.settled ? 0 : old.owes[seats[d]][seats[c]];
            }
        }
    }

    function blockOrUnblock(uint256 seed) public {
        Dice memory dice = Dice(seed);
        uint256 i = dice.roll(FIRMS);
        // Unblocking is more likely, so that most of the time nobody is blocked.
        cusdc.setBlocked(firms[i], dice.roll(4) == 0);
    }

    function claim(uint256 seed) public {
        uint256 from = seed % FIRMS;
        for (uint256 k; k < FIRMS; ++k) {
            uint256 i = (from + k) % FIRMS;
            if (euint64.unwrap(netroom.heldFor(firms[i])) == 0 || cusdc.blocked(firms[i])) continue;
            vm.prank(firms[from]); // whoever calls, the money goes to firm i
            netroom.claimHeld(firms[i]);
            wallet[i] += held[i];
            held[i] = 0;
            ++claims;
            return;
        }
    }

    function letTimePass(uint256 seed) public {
        vm.warp(block.timestamp + seed % 12 hours);
    }

    // --- what the books say ---

    /// Money the firm has paid into rooms that are still open.
    function _waiting(uint256 i) internal view returns (uint256 sum) {
        for (uint256 id = 1; id <= netroom.roomCount(); ++id) {
            Copy storage room = rooms[id];
            if (!room.open) continue;
            for (uint256 seat; seat < room.who.length; ++seat) {
                if (room.who[seat] == i) sum += room.paid[seat];
            }
        }
    }

    // --- inside ---

    function _pickMembers(uint256[] memory order, address[] memory members)
        internal
        view
        returns (address[] memory)
    {
        for (uint256 k; k < members.length; ++k) {
            members[k] = firms[order[k]];
        }
        return members;
    }

    function _submitRow(Dice memory dice, uint256 id, uint256 seat) internal {
        Copy storage room = rooms[id];
        uint256 n = room.who.length;
        uint64[] memory row = new uint64[](n - 1);
        for (uint256 k; k < n - 1; ++k) {
            if (dice.roll(3) != 0) row[k] = uint64(dice.roll(10_000 * USD));
            if (dice.roll(80) == 0) row[k] = type(uint64).max;
            uint64 kept = row[k] > 2 ** 56 ? 2 ** 56 : row[k];
            room.owes[seat][k < seat ? k : k + 1] = kept;
        }
        address firm = firms[room.who[seat]];
        (externalEuint64[] memory h, bytes memory p) = _encryptRow(row, firm);
        vm.prank(firm);
        netroom.submit(id, h, p);
        room.submitted |= 1 << seat;
    }

    function _fundSeat(uint256 id, uint256 seat) internal {
        Copy storage room = rooms[id];
        uint256 i = room.who[seat];
        if (cusdc.blocked(firms[i])) return;
        _fund(id, i);
        room.funded |= 1 << seat;
        (uint256 toPay,) = _net(room.owes, seat);
        uint256 missing = toPay - room.paid[seat];
        if (wallet[i] >= missing) {
            wallet[i] -= missing;
            room.paid[seat] = toPay;
        }
    }

    /// Settles or unwinds as a random member, or as a stranger once the deadline is over. Money for members the
    /// token refuses is held.
    function _close(Dice memory dice, uint256 id, bytes memory data, uint256[] memory amounts) internal {
        Copy storage room = rooms[id];
        uint256 n = room.who.length;
        bool late = block.timestamp >= room.deadline;
        vm.prank(late ? stranger : firms[room.who[dice.roll(n)]]);
        (bool ok,) = address(netroom).call(data);
        require(ok, "closing failed");
        room.open = false;
        _payBack(id, amounts);
    }

    function _payBack(uint256 id, uint256[] memory amounts) internal {
        Copy storage room = rooms[id];
        for (uint256 seat; seat < room.who.length; ++seat) {
            if (room.funded & (1 << seat) == 0) continue;
            uint256 i = room.who[seat];
            if (cusdc.blocked(firms[i])) {
                held[i] += amounts[seat];
                ++heldPayouts;
            } else {
                wallet[i] += amounts[seat];
            }
        }
    }

    /// Whether somebody funded and the token refuses all who did.
    function _allBlocked(uint256 id) internal view returns (bool) {
        Copy storage room = rooms[id];
        for (uint256 seat; seat < room.who.length; ++seat) {
            if (room.funded & (1 << seat) != 0 && !cusdc.blocked(firms[room.who[seat]])) return false;
        }
        return room.funded != 0;
    }

    function _openRooms() internal view returns (uint256 count) {
        for (uint256 id = 1; id <= netroom.roomCount(); ++id) {
            if (rooms[id].open) ++count;
        }
    }

    /// A random room for which `fits` holds, or 0.
    function _pick(Dice memory dice, function(Copy storage) internal view returns (bool) fits)
        internal
        view
        returns (uint256)
    {
        uint256 count = netroom.roomCount();
        if (count == 0) return 0;
        uint256 from = dice.roll(count);
        for (uint256 k; k < count; ++k) {
            uint256 id = 1 + (from + k) % count;
            if (fits(rooms[id])) return id;
        }
        return 0;
    }

    function _all(Copy storage room) internal view returns (uint256) {
        return (1 << room.who.length) - 1;
    }

    function _canSubmit(Copy storage room) internal view returns (bool) {
        return room.open && room.funded == 0 && block.timestamp < room.deadline;
    }

    function _canFund(Copy storage room) internal view returns (bool) {
        return room.open && room.submitted == _all(room) && block.timestamp < room.deadline;
    }

    function _awaitsFunds(Copy storage room) internal view returns (bool) {
        return _canFund(room) && room.funded != _all(room);
    }

    function _canSettle(Copy storage room) internal view returns (bool) {
        return room.open && room.funded == _all(room);
    }

    function _canUnwind(Copy storage room) internal view returns (bool) {
        return room.open && room.funded != _all(room);
    }

    function _canRerun(Copy storage room) internal view returns (bool) {
        if (room.unwound && room.previous != 0) return false; // the room before it is the one to carry over
        if (room.who.length == 0 || room.open) return false;
        return room.next == 0 || _canUnwind(rooms[room.next]);
    }
}

/// Random sequences of actions over several rooms. After every action the money has to add up.
contract InvariantTest is RoomRunner {
    function setUp() public override {
        super.setUp();
        for (uint256 i; i < FIRMS; ++i) {
            vm.prank(firms[i]);
            cusdc.setOperator(address(netroom), type(uint48).max);
        }
        for (uint256 seed; seed < 2 * FIRMS; ++seed) {
            topUp(seed);
        }
        targetContract(address(this));
        targetSelector(FuzzSelector({addr: address(this), selectors: _selectors()}));
    }

    /// forge-config: default.invariant.runs = 12
    /// forge-config: default.invariant.depth = 120
    /// forge-config: default.invariant.fail-on-revert = true
    /// forge-config: default.invariant.shrink-run-limit = 30
    function invariant_theMoneyAlwaysAddsUp() public {
        _checkBooks();
    }

    /// At the end of every sequence: whatever state the rooms are in, everybody can get everything out.
    function afterInvariant() public {
        _endEverything();
    }

    /// Random sequences could in theory never get anywhere. This one has to reach every kind of ending.
    function test_aLongRandomRunReachesEveryOutcome() public {
        function(uint256)[13] memory actions = [
            openRoom,
            submitRow,
            submitMissingRows,
            fundOne,
            fundEveryone,
            topUp,
            spend,
            settleRoom,
            unwindRoom,
            rerunRoom,
            blockOrUnblock,
            claim,
            letTimePass
        ];
        for (uint256 i; i < 900; ++i) {
            uint256 seed = uint256(keccak256(abi.encode("long run", i)));
            actions[seed % actions.length](seed);
            if (i % 20 == 0) _checkBooks();
        }
        _checkBooks();
        assertGt(settledRooms, 3, "settled");
        assertGt(refundedRooms, 3, "refunded because somebody was short");
        assertGt(unwoundRooms, 3, "unwound");
        assertGt(reruns, 3, "carried over");
        assertGt(replaced, 1, "carried over again in place of a waiting room");
        assertGt(heldPayouts, 3, "held");
        assertGt(claims, 3, "claimed");
        for (uint256 i; i < FIRMS; ++i) {
            assertGt(owedNet[i] + dueNet[i], 0, "every firm took part in a room that settled");
        }
        _endEverything();
    }

    /// Nobody is blocked any more and all deadlines are over. A stranger closes what is still open, and members
    /// collect what was held.
    function _endEverything() internal {
        for (uint256 i; i < FIRMS; ++i) {
            cusdc.setBlocked(firms[i], false);
        }
        vm.warp(block.timestamp + 30 days);
        for (uint256 id = 1; id <= netroom.roomCount(); ++id) {
            Netroom.Room memory room = netroom.getRoom(id);
            if (room.stage != Netroom.Stage.Open) continue;
            vm.prank(stranger);
            if (room.funded == (1 << room.size) - 1) netroom.settle(id);
            else netroom.unwind(id);
        }
        for (uint256 i; i < FIRMS; ++i) {
            if (euint64.unwrap(netroom.heldFor(firms[i])) == 0) continue;
            vm.prank(stranger);
            netroom.claimHeld(firms[i]);
        }
        assertEq(_balance(address(netroom)), 0, "something is stuck");
    }

    function _checkBooks() internal {
        uint256 collected;
        uint256 heldInAll;
        for (uint256 i; i < FIRMS; ++i) {
            uint256 inWallet = _balance(firms[i]);
            uint256 waiting = _waiting(i);
            assertEq(inWallet, wallet[i], "the firm's own account");
            euint64 onChain = netroom.heldFor(firms[i]);
            assertEq(euint64.unwrap(onChain) == 0 ? 0 : plaintextOf(onChain), held[i], "held for the firm");

            uint256 all = inWallet + waiting + held[i] + spent[i];
            assertGe(all + owedNet[i], start[i], "nobody loses more than its net debts");
            assertEq(all + owedNet[i], start[i] + dueNet[i], "and everybody gets what it is due");
            collected += waiting;
            heldInAll += held[i];
        }
        assertEq(
            _balance(address(netroom)), collected + heldInAll, "Netroom holds what it owes, no more or less"
        );
        assertEq(_paidIntoOpenRooms(), collected, "and its own records say the same");
    }

    /// The same sum, read from the contract instead of from the plain copy.
    function _paidIntoOpenRooms() internal returns (uint256 sum) {
        for (uint256 id = 1; id <= netroom.roomCount(); ++id) {
            Netroom.Room memory room = netroom.getRoom(id);
            if (room.stage != Netroom.Stage.Open) continue;
            for (uint256 seat; seat < room.size; ++seat) {
                if (room.funded & (1 << seat) != 0) sum += plaintextOf(netroom.getSeat(id, seat).paidIn);
            }
        }
    }

    function _selectors() internal pure returns (bytes4[] memory list) {
        list = new bytes4[](13);
        list[0] = this.openRoom.selector;
        list[1] = this.submitRow.selector;
        list[2] = this.submitMissingRows.selector;
        list[3] = this.fundOne.selector;
        list[4] = this.fundEveryone.selector;
        list[5] = this.topUp.selector;
        list[6] = this.spend.selector;
        list[7] = this.settleRoom.selector;
        list[8] = this.unwindRoom.selector;
        list[9] = this.rerunRoom.selector;
        list[10] = this.blockOrUnblock.selector;
        list[11] = this.claim.selector;
        list[12] = this.letTimePass.selector;
    }
}
