// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ebool, euint64, externalEuint64} from "encrypted-types/EncryptedTypes.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {Netroom} from "../src/Netroom.sol";
import {PracticePartner} from "../src/practice/PracticeDesk.sol";
import {Base} from "./Base.t.sol";
import {TestConfidentialUSDC} from "./mocks/Tokens.sol";

interface IExecutor {
    function getHCULimitAddress() external view returns (address);
}

interface ICompute {
    function setMaxHCUDepthPerTx(uint48 limit) external;
}

interface IOwned {
    function owner() external view returns (address);
}

/// The normal life of a room: open, submit, fund, settle or unwind, and every way a step can be refused.
/// Expected amounts always come from plain arithmetic in Base, never from the contract.
contract RoomTest is Base {
    // --- helpers ---

    /// Debts of different sizes for any number of firms, some of them zero.
    function _mixed(uint256 n) internal pure returns (uint64[][] memory m) {
        m = _matrix(n);
        for (uint256 i; i < n; ++i) {
            for (uint256 j; j < n; ++j) {
                if (i != j) m[i][j] = uint64((i * 7 + j * 3 + 1) % 11) * 137 * USD + uint64(i);
            }
        }
    }

    function _balances(uint256 n) internal returns (uint64[] memory b) {
        b = new uint64[](n);
        for (uint256 i; i < n; ++i) {
            b[i] = _balance(firms[i]);
        }
    }

    function _seat(uint256 id, uint256 i) internal view returns (Netroom.Seat memory) {
        return netroom.getSeat(id, i);
    }

    /// Member `i` reads its own `ok` with its own key.
    function _okSeenBy(uint256 id, uint256 i) internal returns (bool) {
        return decrypt(_seat(id, i).ok, address(netroom), keys[i]);
    }

    function _settledSeenBy(uint256 id, uint256 i) internal returns (bool) {
        return decrypt(netroom.getRoom(id).settledOk, address(netroom), keys[i]);
    }

    /// Checks every member's result and balance after a room settled in full.
    function _checkSettled(uint256 id, uint64[][] memory m, uint64[] memory before) internal {
        uint256 n = m.length;
        uint256 sumBefore;
        uint256 sumAfter;
        for (uint256 i; i < n; ++i) {
            (uint256 toPay, uint256 toReceive) = _net(m, i);
            Netroom.Seat memory s = _seat(id, i);
            assertEq(plaintextOf(s.toPay), toPay, "toPay");
            assertEq(plaintextOf(s.toReceive), toReceive, "toReceive");
            assertEq(plaintextOf(s.paidIn), toPay, "paidIn");
            assertEq(plaintextOf(s.paidOut), toReceive, "paidOut");
            assertTrue(plaintextOf(s.ok), "ok");
            assertEq(plaintextOf(s.whoPaid), (1 << n) - 1, "whoPaid");
            uint64 afterwards = _balance(firms[i]);
            assertEq(uint256(afterwards) + toPay, uint256(before[i]) + toReceive, "balance");
            sumBefore += before[i];
            sumAfter += afterwards;
        }
        assertEq(sumAfter, sumBefore, "money appeared or vanished");
        assertEq(_balance(address(netroom)), 0, "money left behind");
        Netroom.Room memory r = netroom.getRoom(id);
        assertTrue(plaintextOf(r.settledOk), "settledOk");
        assertEq(uint8(r.stage), uint8(Netroom.Stage.Closed));
        assertEq(r.closedBlock, block.number);
    }

    function _runAndCheck(uint64[][] memory m) internal returns (uint256 id) {
        uint256 n = m.length;
        id = _readyRoom(n, n >= netroom.MIN_MEMBERS_TO_PUBLISH());
        uint64[] memory before = _balances(n);
        _submitAll(id, m);
        _fundAll(id, n);
        _settle(id);
        _checkSettled(id, m, before);
    }

    /// None of the four steps may work on this room.
    function _expectNotOpen(uint256 id) internal {
        (externalEuint64[] memory h, bytes memory p) = _encryptRow(new uint64[](2), firms[0]);
        bytes memory err = abi.encodeWithSelector(Netroom.NotOpen.selector, id);
        vm.startPrank(firms[0]);
        vm.expectRevert(err);
        netroom.submit(id, h, p);
        vm.expectRevert(err);
        netroom.fund(id, 3);
        vm.expectRevert(err);
        netroom.settle(id);
        vm.expectRevert(err);
        netroom.unwind(id);
        vm.stopPrank();
    }

    /// decryptPublic behind an external call, so a refusal can be asserted.
    function publicRead(bytes32 handle) external returns (uint64) {
        return decryptPublic(euint64.wrap(handle));
    }

    function publicReadBool(bytes32 handle) external returns (bool) {
        return decryptPublic(ebool.wrap(handle));
    }

    function _notPublic(bytes32 handle) internal pure returns (bytes memory) {
        return abi.encodeWithSignature("CleartextErrorHandleNotAllowedForPublicDecryption(bytes32)", handle);
    }

    // --- settling ---

    function test_fiveFirmsSettleToExactlyOwedMinusOwes() public {
        uint64[][] memory m = _circle();
        uint256 id = _runAndCheck(m);
        // The example by hand, so the helper itself is checked too: seat 2 owes 8,500 and is owed 6,300.
        assertEq(plaintextOf(_seat(id, 2).toPay), 2_200 * USD);
        assertEq(_balance(firms[2]), START_BALANCE - 2_200 * USD);
        assertEq(_balance(firms[4]), START_BALANCE + 1_300 * USD);
    }

    function test_settlesAtEverySize() public {
        for (uint256 n = netroom.MIN_MEMBERS(); n <= netroom.MAX_MEMBERS(); ++n) {
            uint256 snap = vm.snapshotState();
            uint64[][] memory m = _mixed(n);
            uint256 id = _runAndCheck(m);
            assertEq(netroom.getRoom(id).size, n);
            if (n >= netroom.MIN_MEMBERS_TO_PUBLISH()) {
                (uint256 gross, uint256 net) = _totalsOf(m);
                (bool ok, uint64 g, uint64 p,) = _publicTotals(id);
                assertTrue(ok);
                assertEq(g, gross);
                assertEq(p, net);
            }
            vm.revertToState(snap);
        }
    }

    function test_memberThatOwesWhatItIsOwedPaysNothing() public {
        uint64[][] memory m = _matrix(3);
        m[0][1] = 500 * USD;
        m[2][0] = 300 * USD;
        m[1][0] = 200 * USD;
        m[2][1] = 40 * USD;
        uint256 id = _runAndCheck(m);
        assertEq(plaintextOf(_seat(id, 0).toPay), 0);
        assertEq(plaintextOf(_seat(id, 0).toReceive), 0);
        assertEq(_balance(firms[0]), START_BALANCE);
        assertEq(_balance(firms[2]), START_BALANCE - 340 * USD);
    }

    function test_roomFullOfZerosSettles() public {
        uint256 id = _runAndCheck(_matrix(4));
        for (uint256 i; i < 4; ++i) {
            assertEq(_balance(firms[i]), START_BALANCE);
        }
        (bool ok, uint64 gross, uint64 net,) = _publicTotals(id);
        assertTrue(ok);
        assertEq(gross, 0);
        assertEq(net, 0);
    }

    function test_twoWayDebtsBetweenTheSamePairCancel() public {
        uint64[][] memory m = _matrix(3);
        m[0][1] = 900 * USD;
        m[1][0] = 650 * USD;
        uint256 id = _runAndCheck(m);
        assertEq(plaintextOf(_seat(id, 0).toPay), 250 * USD);
        assertEq(plaintextOf(_seat(id, 1).toReceive), 250 * USD);
        assertEq(_balance(firms[2]), START_BALANCE);
    }

    function test_contractMemberTakesPartWithHandlesAndNoProof() public {
        PracticePartner partner = new PracticePartner(netroom);
        _give(firms[0], START_BALANCE);
        _give(firms[1], START_BALANCE);
        _give(address(partner), START_BALANCE);
        _approve(0);
        _approve(1);
        address[] memory g = _group(3);
        g[2] = address(partner);
        uint256 id = netroom.open(g, uint64(block.timestamp + 1 days), false, 0);

        uint64[][] memory m = _matrix(3);
        m[0][1] = 700 * USD;
        m[0][2] = 5_000 * USD;
        m[1][2] = 100 * USD;
        _submit(id, m, 0);
        _submit(id, m, 1);
        uint32[] memory least = new uint32[](2);
        least[0] = 2_000;
        partner.submit(id, least);

        // The partner draws its amounts at random under encryption. The test looks them up and then expects
        // the usual arithmetic.
        euint64[] memory lines = netroom.getLines(id);
        m[2][0] = plaintextOf(lines[2 * 3 + 0]);
        m[2][1] = plaintextOf(lines[2 * 3 + 1]);
        assertGe(m[2][0], 2_000 * USD);
        assertLe(m[2][0], 3_023 * USD);
        // Where its base is zero it owes nothing in half of all rooms, and 512 to 1,023 dollars in the others.
        assertTrue(m[2][1] == 0 || (m[2][1] >= 512 * USD && m[2][1] <= 1_023 * USD));

        uint32 v = _version(id);
        _fund(id, 0);
        _fund(id, 1);
        partner.fund(id, v);
        _settle(id);
        for (uint256 i; i < 3; ++i) {
            (uint256 toPay, uint256 toReceive) = _net(m, i);
            assertEq(uint256(_balance(g[i])) + toPay, START_BALANCE + toReceive);
        }
        assertEq(_balance(address(netroom)), 0);
    }

    // --- published totals ---

    function test_publishedTotalsMatchPlainArithmeticAndAreStored() public {
        uint64[][] memory m = _circle();
        uint256 id = _runAndCheck(m);
        (uint256 wantGross, uint256 wantNet) = _totalsOf(m);
        assertEq(wantGross, 33_700 * USD);
        assertEq(wantNet, 2_300 * USD);

        (bool ok, uint64 gross, uint64 net, bytes memory proof) = _publicTotals(id);
        assertTrue(ok);
        assertEq(gross, wantGross);
        assertEq(net, wantNet);
        assertFalse(netroom.getRoom(id).recorded);
        assertEq(netroom.getTotals(id).gross, 0);

        // Anyone may bring the values, because they come with the key network's signatures.
        vm.prank(stranger);
        netroom.recordTotals(id, ok, gross, net, proof);
        Netroom.Totals memory t = netroom.getTotals(id);
        assertTrue(t.settled);
        assertEq(t.gross, wantGross);
        assertEq(t.net, wantNet);
        assertTrue(netroom.getRoom(id).recorded);

        vm.expectRevert(abi.encodeWithSelector(Netroom.NothingToRecord.selector, id));
        netroom.recordTotals(id, ok, gross, net, proof);
    }

    function test_totalsStayUnreadableWhenNotPublished() public {
        uint256 id = _readyRoom(5, false);
        _submitAll(id, _circle());
        _fundAll(id, 5);
        _settle(id);
        Netroom.Room memory r = netroom.getRoom(id);
        assertFalse(r.publishTotals);
        bytes32 settledOk = ebool.unwrap(r.settledOk);
        vm.expectRevert(_notPublic(settledOk));
        this.publicReadBool(settledOk);
        // The totals were never even added up.
        assertEq(euint64.unwrap(r.gross), 0);
        assertEq(euint64.unwrap(r.net), 0);
        vm.expectRevert(abi.encodeWithSelector(Netroom.NothingToRecord.selector, id));
        netroom.recordTotals(id, true, 33_700 * USD, 2_300 * USD, "");
    }

    function test_runningTotalsOfAPublishingRoomStayUnreadable() public {
        uint256 id = _readyRoom(5, true);
        _submitAll(id, _circle());
        _fundAll(id, 5);
        (uint256 gross, uint256 net) = _totalsOf(_circle());
        Netroom.Room memory open = netroom.getRoom(id);
        assertEq(plaintextOf(open.gross), gross);
        assertEq(plaintextOf(open.net), net);
        _settle(id);
        // The published values are new ones. What the room added up along the way stays closed.
        bytes32[2] memory running = [euint64.unwrap(open.gross), euint64.unwrap(open.net)];
        for (uint256 k; k < 2; ++k) {
            vm.expectRevert(_notPublic(running[k]));
            this.publicRead(running[k]);
        }
    }

    function test_totalsCannotBeRecordedBeforeTheRoomCloses() public {
        uint256 id = _readyRoom(4, true);
        _submitAll(id, _matrix(4));
        _fundAll(id, 4);
        vm.expectRevert(abi.encodeWithSelector(Netroom.NothingToRecord.selector, id));
        netroom.recordTotals(id, true, 0, 0, "");
        vm.expectRevert(abi.encodeWithSelector(Netroom.NothingToRecord.selector, 99));
        netroom.recordTotals(99, true, 0, 0, "");
    }

    function test_unwoundRoomHasNoTotals() public {
        uint256 id = _readyRoom(4, true);
        _submitAll(id, _matrix(4));
        _fund(id, 1);
        vm.prank(firms[0]);
        netroom.unwind(id);
        vm.expectRevert(abi.encodeWithSelector(Netroom.NothingToRecord.selector, id));
        netroom.recordTotals(id, false, 0, 0, "");
    }

    function test_publishingNeedsFourMembers() public {
        address[] memory three = _group(3);
        uint64 deadline = uint64(block.timestamp + 1 days);
        vm.expectRevert(abi.encodeWithSelector(Netroom.TooFewToPublish.selector, 3));
        netroom.open(three, deadline, true, 0);
        netroom.open(three, deadline, false, 0);
        uint256 id = netroom.open(_group(4), deadline, true, 0);
        assertTrue(netroom.getRoom(id).publishTotals);
    }

    // --- rows ---

    function test_rowCanBeReplacedUntilSomebodyFunds() public {
        uint256 id = _readyRoom(5, false);
        uint64[][] memory m = _circle();
        _submitAll(id, m);
        assertEq(_version(id), 5);
        uint64[] memory before = _balances(5);

        m[0][1] = 10 * USD;
        m[0][2] = 77 * USD;
        m[0][3] = 0;
        _submit(id, m, 0);
        assertEq(_version(id), 6);
        assertEq(plaintextOf(netroom.getLines(id)[1]), 10 * USD);

        _fundAll(id, 5);
        _settle(id);
        _checkSettled(id, m, before);
    }

    function test_rowsFreezeOnceSomebodyFunds() public {
        uint256 id = _readyRoom(3, false);
        _submitAll(id, _matrix(3));
        _fund(id, 1);
        (externalEuint64[] memory h, bytes memory p) = _encryptRow(new uint64[](2), firms[0]);
        vm.prank(firms[0]);
        vm.expectRevert(Netroom.RowsAreFrozen.selector);
        netroom.submit(id, h, p);
        assertEq(_version(id), 3);
    }

    function test_fundRefusesAnOldVersionOfTheRows() public {
        uint256 id = _readyRoom(3, false);
        uint64[][] memory m = _matrix(3);
        _submitAll(id, m);
        uint32 checked = _version(id);
        m[1][0] = 5 * USD;
        _submit(id, m, 1);
        vm.prank(firms[0]);
        vm.expectRevert(abi.encodeWithSelector(Netroom.RowsChanged.selector, checked + 1));
        netroom.fund(id, checked);
        vm.prank(firms[0]);
        netroom.fund(id, checked + 1);
        assertEq(netroom.getRoom(id).funded, 1);
    }

    function test_rowMustHaveOneEntryPerOtherMember() public {
        uint256 id = _open(4, false);
        for (uint256 length = 1; length <= 5; ++length) {
            if (length == 3) continue;
            (externalEuint64[] memory h, bytes memory p) = _encryptRow(new uint64[](length), firms[0]);
            vm.prank(firms[0]);
            vm.expectRevert(abi.encodeWithSelector(Netroom.WrongRowLength.selector, 3, length));
            netroom.submit(id, h, p);
        }
        externalEuint64[] memory none;
        vm.prank(firms[0]);
        vm.expectRevert(abi.encodeWithSelector(Netroom.WrongRowLength.selector, 3, 0));
        netroom.submit(id, none, "");
    }

    function test_theSameCiphertextInTwoPlacesCountsTwice() public {
        uint256 id = _readyRoom(3, false);
        uint64[][] memory m = _matrix(3);
        m[1][0] = 10 * USD;
        m[2][0] = 10 * USD;
        _submit(id, m, 1);
        _submit(id, m, 2);
        uint64[] memory row = new uint64[](2);
        row[0] = 100 * USD;
        (externalEuint64[] memory h, bytes memory p) = _encryptRow(row, firms[0]);
        h[1] = h[0];
        vm.prank(firms[0]);
        netroom.submit(id, h, p);
        _fundAll(id, 3);
        _settle(id);
        assertEq(_balance(firms[0]), START_BALANCE - 180 * USD);
        assertEq(_balance(firms[1]), START_BALANCE + 90 * USD);
        assertEq(_balance(firms[2]), START_BALANCE + 90 * USD);
    }

    // --- funding ---

    function test_memberWhoNeverHeldTheTokenCanFundAndIsPaid() public {
        uint64[][] memory m = _matrix(3);
        m[0][2] = 1_234 * USD;
        m[1][2] = 66 * USD;
        m[2][1] = 100 * USD;
        _give(firms[0], START_BALANCE);
        _give(firms[1], START_BALANCE);
        for (uint256 i; i < 3; ++i) {
            _approve(i);
        }
        assertEq(euint64.unwrap(cusdc.confidentialBalanceOf(firms[2])), 0, "seat 2 already held some");
        uint256 id = _open(3, false);
        _submitAll(id, m);
        _fundAll(id, 3);
        assertTrue(_okSeenBy(id, 2));
        _settle(id);
        assertTrue(_settledSeenBy(id, 2));
        assertEq(_balance(firms[2]), 1_200 * USD);
        assertEq(decrypt(_seat(id, 2).paidOut, address(netroom), keys[2]), 1_200 * USD);
        assertEq(_balance(firms[0]), START_BALANCE - 1_234 * USD);
        assertEq(_balance(firms[1]), START_BALANCE + 34 * USD);
    }

    function test_memberWhoNeverHeldTheTokenAndOwesIsShortWithoutRevert() public {
        uint64[][] memory m = _matrix(3);
        m[2][0] = 50 * USD;
        m[1][0] = 20 * USD;
        _give(firms[0], START_BALANCE);
        _give(firms[1], START_BALANCE);
        for (uint256 i; i < 3; ++i) {
            _approve(i);
        }
        uint256 id = _open(3, false);
        _submitAll(id, m);
        _fundAll(id, 3);
        assertFalse(_okSeenBy(id, 2));
        assertEq(decrypt(_seat(id, 2).paidIn, address(netroom), keys[2]), 0);
        assertEq(decrypt(_seat(id, 2).toPay, address(netroom), keys[2]), 50 * USD);
        _settle(id);
        assertFalse(_settledSeenBy(id, 2));
        assertEq(_balance(firms[0]), START_BALANCE);
        assertEq(_balance(firms[1]), START_BALANCE);
        assertEq(_balance(firms[2]), 0);
        assertEq(_balance(address(netroom)), 0);
    }

    function test_shortMemberCanTopUpAndTheRoomSettles() public {
        uint64[][] memory m = _circle();
        for (uint256 i; i < 5; ++i) {
            // Seat 2 has to pay 2,200 and starts with 2,199.999999.
            _give(firms[i], i == 2 ? 2_200 * USD - 1 : START_BALANCE);
            _approve(i);
        }
        uint256 id = _open(5, false);
        _submitAll(id, m);
        _fundAll(id, 5);
        assertFalse(_okSeenBy(id, 2));
        assertFalse(_settledSeenBy(id, 0));
        assertEq(_balance(firms[2]), 2_200 * USD - 1, "a short payment must move nothing");

        _give(firms[2], 1);
        uint64[] memory before = _balances(5);
        before[0] += 100 * USD; // Seat 0 has already paid in its 100.
        _fund(id, 2);
        assertTrue(_okSeenBy(id, 2));
        assertTrue(_settledSeenBy(id, 0), "worked out again after the top-up");
        assertEq(_balance(firms[2]), 0);
        _settle(id);
        _checkSettled(id, m, before);
    }

    function test_secondFundByAPaidMemberMovesNothing() public {
        uint64[][] memory m = _circle();
        uint256 id = _readyRoom(5, false);
        uint64[] memory before = _balances(5);
        _submitAll(id, m);
        _fund(id, 2); // pays 2,200
        _fund(id, 4); // is due 1,300
        uint64 payer = _balance(firms[2]);
        uint64 receiver = _balance(firms[4]);
        assertEq(payer, START_BALANCE - 2_200 * USD);
        assertEq(receiver, START_BALANCE);

        _fund(id, 2);
        _fund(id, 4);
        assertEq(_balance(firms[2]), payer);
        assertEq(_balance(firms[4]), receiver);
        assertEq(_balance(address(netroom)), 2_200 * USD);
        assertEq(plaintextOf(_seat(id, 2).paidIn), 2_200 * USD);
        assertTrue(_okSeenBy(id, 2));
        assertTrue(_okSeenBy(id, 4));
        assertEq(netroom.getRoom(id).funded, (1 << 2) | (1 << 4));

        _fund(id, 0);
        _fund(id, 1);
        _fund(id, 3);
        _settle(id);
        _checkSettled(id, m, before);
    }

    function test_oneShortMemberMeansEveryoneGetsExactlyTheirMoneyBack() public {
        uint64[][] memory m = _circle();
        for (uint256 i; i < 5; ++i) {
            _give(firms[i], i == 2 ? 2_000 * USD : START_BALANCE - uint64(i));
            _approve(i);
        }
        uint256 id = _open(5, true);
        uint64[] memory before = _balances(5);
        _submitAll(id, m);
        _fundAll(id, 5);
        assertEq(_balance(firms[0]), before[0] - 100 * USD);
        _settle(id);
        for (uint256 i; i < 5; ++i) {
            assertEq(_balance(firms[i]), before[i], "refund is not exact");
            Netroom.Seat memory s = _seat(id, i);
            assertEq(plaintextOf(s.paidOut), plaintextOf(s.paidIn));
            assertFalse(_settledSeenBy(id, i));
        }
        assertEq(_balance(address(netroom)), 0);
        // A room that did not settle publishes that fact and no amounts.
        (bool ok, uint64 gross, uint64 net, bytes memory proof) = _publicTotals(id);
        assertFalse(ok);
        assertEq(gross, 0);
        assertEq(net, 0);
        netroom.recordTotals(id, ok, gross, net, proof);
        assertFalse(netroom.getTotals(id).settled);
    }

    function test_anySeatBeingShortStopsTheRoom() public {
        for (uint256 seat; seat < 4; ++seat) {
            uint256 snap = vm.snapshotState();
            uint64[][] memory m = _matrix(4);
            uint256 other = (seat + 1) % 4;
            m[seat][other] = 40 * USD;
            for (uint256 i; i < 4; ++i) {
                _give(firms[i], i == seat ? 39 * USD : START_BALANCE);
                _approve(i);
            }
            uint256 id = _open(4, false);
            _submitAll(id, m);
            _fundAll(id, 4);
            for (uint256 i; i < 4; ++i) {
                assertEq(_okSeenBy(id, i), i != seat);
            }
            for (uint256 i; i < 4; ++i) {
                assertFalse(_settledSeenBy(id, i), "known before closing");
            }
            _settle(id);
            assertFalse(_settledSeenBy(id, other));
            for (uint256 i; i < 4; ++i) {
                uint256 seen = decrypt(_seat(id, i).whoPaid, address(netroom), keys[i]);
                assertEq(seen, i == seat ? 0 : 15 - (1 << seat), "whoPaid");
            }
            assertEq(_balance(firms[seat]), 39 * USD);
            assertEq(_balance(firms[other]), START_BALANCE);
            vm.revertToState(snap);
        }
    }

    function test_refundsNeverTouchTheMoneyOfAnotherRoom() public {
        for (uint256 i; i < 5; ++i) {
            // In the second room seat 2 has to pay 2,200 and has 2,000.
            _give(firms[i], i == 2 ? 2_000 * USD : START_BALANCE);
            _approve(i);
        }
        uint64[][] memory first = _matrix(3);
        first[0][1] = 3_000 * USD;
        uint256 waiting = _open(3, false);
        _submitAll(waiting, first);
        _fundAll(waiting, 3);
        assertEq(_balance(address(netroom)), 3_000 * USD);

        uint64[] memory before = _balances(5);
        uint256 id = _open(5, false);
        _submitAll(id, _circle());
        _fundAll(id, 5);
        _settle(id);
        assertFalse(_settledSeenBy(id, 2));
        for (uint256 i; i < 5; ++i) {
            assertEq(_balance(firms[i]), before[i], "refund is not exact");
        }
        assertEq(_balance(address(netroom)), 3_000 * USD);

        // The same with a room that is called off after the short member funded.
        id = _open(5, false);
        _submitAll(id, _circle());
        _fund(id, 2);
        _fund(id, 0);
        vm.prank(firms[3]);
        netroom.unwind(id);
        assertEq(_balance(firms[0]), before[0]);
        assertEq(_balance(firms[2]), before[2]);
        assertEq(_balance(address(netroom)), 3_000 * USD);

        _settle(waiting);
        assertTrue(_settledSeenBy(waiting, 2));
        assertEq(_balance(firms[1]), before[1] + 3_000 * USD);
        assertEq(_balance(address(netroom)), 0);
    }

    function test_fundNeedsTheOperatorRight() public {
        uint256 id = _readyRoom(3, false);
        _submitAll(id, _matrix(3));
        vm.prank(firms[1]);
        cusdc.setOperator(address(netroom), 0);
        uint32 v = _version(id);
        vm.prank(firms[1]);
        vm.expectRevert(Netroom.NotOperator.selector);
        netroom.fund(id, v);
        _approve(1);
        _fund(id, 1);
        assertEq(netroom.getRoom(id).funded, 1 << 1);
    }

    function test_fundNeedsEveryRow() public {
        uint256 id = _readyRoom(3, false);
        uint64[][] memory m = _matrix(3);
        _submit(id, m, 0);
        _submit(id, m, 2);
        vm.prank(firms[0]);
        vm.expectRevert(Netroom.RowsMissing.selector);
        netroom.fund(id, 2);
    }

    // --- closing ---

    function test_settleNeedsEveryoneToHaveFunded() public {
        uint256 id = _readyRoom(3, false);
        _submitAll(id, _matrix(3));
        _fund(id, 0);
        _fund(id, 1);
        vm.prank(firms[0]);
        vm.expectRevert(Netroom.NotEveryoneFunded.selector);
        netroom.settle(id);
        vm.warp(netroom.getRoom(id).deadline);
        vm.prank(firms[0]);
        vm.expectRevert(Netroom.NotEveryoneFunded.selector);
        netroom.settle(id);
    }

    function test_strangerCanSettleOnlyAfterTheDeadline() public {
        uint64[][] memory m = _circle();
        uint256 id = _readyRoom(5, false);
        uint64[] memory before = _balances(5);
        _submitAll(id, m);
        _fundAll(id, 5);
        uint64 deadline = netroom.getRoom(id).deadline;
        vm.warp(deadline - 1);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Netroom.MembersOnlyUntil.selector, deadline));
        netroom.settle(id);
        vm.warp(deadline);
        vm.prank(stranger);
        netroom.settle(id);
        _checkSettled(id, m, before);
    }

    function test_memberCanStillSettleLongAfterTheDeadline() public {
        uint64[][] memory m = _circle();
        uint256 id = _readyRoom(5, false);
        uint64[] memory before = _balances(5);
        _submitAll(id, m);
        _fundAll(id, 5);
        // Also longer than any operator right lasts here: settling needs none.
        vm.warp(block.timestamp + 400 days);
        vm.prank(firms[3]);
        netroom.settle(id);
        _checkSettled(id, m, before);
    }

    function test_memberCanUnwindUntilEveryoneHasFunded() public {
        uint256 id = _readyRoom(5, false);
        uint64[] memory before = _balances(5);
        _submitAll(id, _circle());
        for (uint256 i; i < 4; ++i) {
            _fund(id, i);
        }
        assertEq(_balance(address(netroom)), 2_300 * USD);
        // Seat 4 never funded. It may still call the room off.
        vm.prank(firms[4]);
        netroom.unwind(id);
        for (uint256 i; i < 5; ++i) {
            assertEq(_balance(firms[i]), before[i]);
        }
        assertEq(_balance(address(netroom)), 0);
        assertEq(plaintextOf(_seat(id, 2).paidOut), 2_200 * USD);
        assertEq(euint64.unwrap(_seat(id, 4).paidOut), 0);
        Netroom.Room memory r = netroom.getRoom(id);
        assertEq(uint8(r.stage), uint8(Netroom.Stage.Unwound));
        assertEq(r.closedBlock, block.number);
    }

    function test_roomNobodyFundedCanBeCalledOff() public {
        uint256 id = _open(3, false);
        vm.prank(firms[1]);
        netroom.unwind(id);
        assertEq(uint8(netroom.getRoom(id).stage), uint8(Netroom.Stage.Unwound));
    }

    function test_strangerCanUnwindOnlyAfterTheDeadline() public {
        uint256 id = _readyRoom(3, false);
        uint64[][] memory m = _matrix(3);
        m[0][1] = 321 * USD;
        _submitAll(id, m);
        _fund(id, 0);
        uint64 deadline = netroom.getRoom(id).deadline;
        vm.warp(deadline - 1);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Netroom.MembersOnlyUntil.selector, deadline));
        netroom.unwind(id);
        assertEq(_balance(firms[0]), START_BALANCE - 321 * USD);
        vm.warp(deadline);
        vm.prank(stranger);
        netroom.unwind(id);
        assertEq(_balance(firms[0]), START_BALANCE);
        assertEq(_balance(address(netroom)), 0);
    }

    function test_nobodyCanUnwindOnceEveryoneHasFunded() public {
        uint256 id = _readyRoom(3, false);
        _submitAll(id, _matrix(3));
        _fundAll(id, 3);
        vm.prank(firms[0]);
        vm.expectRevert(Netroom.EveryoneFunded.selector);
        netroom.unwind(id);
        vm.warp(netroom.getRoom(id).deadline + 1);
        vm.prank(stranger);
        vm.expectRevert(Netroom.EveryoneFunded.selector);
        netroom.unwind(id);
        vm.prank(firms[0]);
        vm.expectRevert(Netroom.EveryoneFunded.selector);
        netroom.unwind(id);
    }

    /// The last way out: something keeps `settle` from working, here a lower compute limit. 30 days after the
    /// deadline anyone can call the full room off. The refunds wait and need no computation to collect.
    function test_aFullRoomNobodyCouldSettleIsRefundedInTheEnd() public {
        uint256 id = _readyRoom(10, true);
        uint64[][] memory m = _matrix(10);
        for (uint256 i; i < 10; ++i) {
            m[i][(i + 1) % 10] = uint64(i + 1) * 100 * USD;
        }
        _submitAll(id, m);
        _fundAll(id, 10);
        address limits = IExecutor(fhevm.protocol().executor).getHCULimitAddress();
        vm.prank(IOwned(fhevm.protocol().acl).owner());
        ICompute(limits).setMaxHCUDepthPerTx(1_000_000);
        vm.prank(firms[0]);
        vm.expectRevert(bytes4(keccak256("HCUTransactionDepthLimitExceeded()")));
        netroom.settle(id);

        vm.warp(uint256(netroom.getRoom(id).deadline) + 30 days - 1);
        vm.prank(firms[0]);
        vm.expectRevert(Netroom.EveryoneFunded.selector);
        netroom.unwind(id);
        vm.warp(block.timestamp + 1);
        vm.prank(stranger);
        netroom.unwind(id);
        assertEq(uint8(netroom.getRoom(id).stage), uint8(Netroom.Stage.Unwound));
        for (uint256 i; i < 10; ++i) {
            (uint256 toPay,) = _net(m, i);
            assertEq(_held(firms[i]), toPay);
            vm.prank(stranger);
            netroom.claimHeld(firms[i]);
            assertEq(_balance(firms[i]), START_BALANCE);
        }
        assertEq(_balance(address(netroom)), 0);
    }

    function test_nothingCanBeEnteredOrPaidAfterTheDeadline() public {
        uint256 id = _readyRoom(3, false);
        _submitAll(id, _matrix(3));
        _fund(id, 0);
        uint64 deadline = netroom.getRoom(id).deadline;
        (externalEuint64[] memory h, bytes memory p) = _encryptRow(new uint64[](2), firms[1]);
        vm.warp(deadline - 1);
        _fund(id, 1);
        vm.warp(deadline);
        bytes memory err = abi.encodeWithSelector(Netroom.DeadlinePassed.selector, deadline);
        vm.prank(firms[1]);
        vm.expectRevert(err);
        netroom.submit(id, h, p);
        vm.prank(firms[2]);
        vm.expectRevert(err);
        netroom.fund(id, 3);
    }

    function test_onlyAnOpenRoomCanBeUsed() public {
        _expectNotOpen(0);
        _expectNotOpen(1);

        uint256 closed = _readyRoom(3, false);
        _submitAll(closed, _matrix(3));
        _fundAll(closed, 3);
        _settle(closed);
        _expectNotOpen(closed);

        uint256 unwound = _open(3, false);
        vm.prank(firms[0]);
        netroom.unwind(unwound);
        _expectNotOpen(unwound);
    }

    function test_pausedTokenStopsASettleButNotAnUnwind() public {
        uint256 funded = _readyRoom(3, false);
        uint64[][] memory m = _matrix(3);
        m[0][1] = 11 * USD;
        _submitAll(funded, m);
        _fundAll(funded, 3);
        uint256 waiting = _open(3, false);
        _submitAll(waiting, m);
        _fund(waiting, 0);

        cusdc.setPaused(true);
        vm.startPrank(firms[0]);
        vm.expectRevert(Netroom.TokenUnavailable.selector);
        netroom.settle(funded);
        assertEq(uint8(netroom.getRoom(funded).stage), uint8(Netroom.Stage.Open));
        // A room that will not complete can still end. The refund waits in Netroom.
        netroom.unwind(waiting);
        vm.expectRevert(TestConfidentialUSDC.Paused.selector);
        netroom.claimHeld(firms[0]);
        vm.stopPrank();
        assertEq(uint8(netroom.getRoom(waiting).stage), uint8(Netroom.Stage.Unwound));
        assertEq(_held(firms[0]), 11 * USD);

        cusdc.setPaused(false);
        _settle(funded);
        vm.prank(firms[0]);
        netroom.claimHeld(firms[0]);
        assertEq(_balance(firms[0]), START_BALANCE - 11 * USD);
        assertEq(_balance(firms[1]), START_BALANCE + 11 * USD);
        assertEq(_balance(address(netroom)), 0);
    }

    // --- opening and membership ---

    function test_openStoresTheRoom() public {
        uint64 deadline = uint64(block.timestamp + 3 days);
        address[] memory g = _group(4);
        vm.prank(stranger);
        uint256 id = netroom.open(g, deadline, true, keccak256("agreement"));
        assertEq(id, 1);
        assertEq(netroom.roomCount(), 1);
        Netroom.Room memory r = netroom.getRoom(id);
        assertEq(uint8(r.stage), uint8(Netroom.Stage.Open));
        assertTrue(r.publishTotals);
        assertFalse(r.recorded);
        assertEq(r.size, 4);
        assertEq(r.submitted, 0);
        assertEq(r.funded, 0);
        assertEq(r.version, 0);
        assertEq(r.deadline, deadline);
        assertEq(r.openedBlock, block.number);
        assertEq(r.closedBlock, 0);
        assertEq(r.opener, stranger);
        assertEq(r.previous, 0);
        assertEq(r.next, 0);
        assertEq(r.terms, keccak256("agreement"));
        assertEq(address(netroom.token()), address(cusdc));
    }

    function test_openRefusesTooFewOrTooManyMembers() public {
        uint64 deadline = uint64(block.timestamp + 1 days);
        uint256[4] memory sizes = [uint256(0), 1, netroom.MIN_MEMBERS() - 1, netroom.MAX_MEMBERS() + 1];
        for (uint256 k; k < 4; ++k) {
            address[] memory g = _group(sizes[k]);
            vm.expectRevert(abi.encodeWithSelector(Netroom.BadSize.selector, sizes[k]));
            netroom.open(g, deadline, false, 0);
        }
        assertEq(netroom.roomCount(), 0);
    }

    function test_openRefusesBadMembers() public {
        uint64 deadline = uint64(block.timestamp + 1 days);
        address[4] memory bad = [address(0), address(netroom), address(cusdc), firms[0]];
        for (uint256 k; k < 4; ++k) {
            address[] memory g = _group(4);
            g[2] = bad[k];
            vm.expectRevert(abi.encodeWithSelector(Netroom.BadMember.selector, bad[k]));
            netroom.open(g, deadline, false, 0);
        }
        assertEq(netroom.roomCount(), 0);
        assertEq(netroom.getRoomsOf(firms[0], 0, 10).length, 0);
    }

    function test_openRefusesBadDeadlines() public {
        address[] memory g = _group(3);
        uint256 window = netroom.MAX_WINDOW();
        assertEq(window, 30 days);
        uint64[4] memory bad =
            [uint64(0), uint64(block.timestamp), uint64(block.timestamp + window + 1), type(uint64).max];
        for (uint256 k; k < 4; ++k) {
            vm.expectRevert(abi.encodeWithSelector(Netroom.BadDeadline.selector, bad[k]));
            netroom.open(g, bad[k], false, 0);
        }
        netroom.open(g, uint64(block.timestamp + 1), false, 0);
        netroom.open(g, uint64(block.timestamp + window), false, 0);
        assertEq(netroom.roomCount(), 2);
    }

    function test_tokenMustBeAContract() public {
        vm.expectRevert(Netroom.BadToken.selector);
        new Netroom(IERC7984(firms[0]));
        vm.expectRevert(Netroom.BadToken.selector);
        new Netroom(IERC7984(address(0)));
    }

    function test_strangerCannotTakePart() public {
        uint256 id = _readyRoom(3, false);
        _submitAll(id, _matrix(3));
        (externalEuint64[] memory h, bytes memory p) = _encryptRow(new uint64[](2), stranger);
        bytes memory err = abi.encodeWithSelector(Netroom.NotMember.selector, stranger);
        vm.startPrank(stranger);
        vm.expectRevert(err);
        netroom.submit(id, h, p);
        vm.expectRevert(err);
        netroom.fund(id, 3);
        vm.stopPrank();
        vm.prank(firms[0]);
        netroom.unwind(id);
        vm.prank(stranger);
        vm.expectRevert(err);
        netroom.rerun(id, 7, uint64(block.timestamp + 1 days));
    }

    function test_claimHeldNeedsSomethingHeld() public {
        vm.prank(firms[0]);
        vm.expectRevert(Netroom.NothingHeld.selector);
        netroom.claimHeld(firms[0]);
    }

    // --- lists ---

    function test_membersAndSeats() public {
        address[] memory g = new address[](3);
        (g[0], g[1], g[2]) = (firms[4], firms[0], firms[7]);
        uint256 id = netroom.open(g, uint64(block.timestamp + 1 days), false, 0);
        assertEq(netroom.getMembers(id), g);
        for (uint256 i; i < 3; ++i) {
            assertEq(netroom.seatOf(id, g[i]), i);
        }
        vm.expectRevert(abi.encodeWithSelector(Netroom.NotMember.selector, stranger));
        netroom.seatOf(id, stranger);
        // A member of this room is nobody in another one.
        vm.expectRevert(abi.encodeWithSelector(Netroom.NotMember.selector, g[0]));
        netroom.seatOf(id + 1, g[0]);
        assertEq(netroom.getMembers(id + 1).length, 0);
    }

    function test_roomListIsPagedNewestFirst() public {
        // Seat 3 is only in the four-member rooms: 2 and 4.
        for (uint256 k; k < 5; ++k) {
            _open(k % 2 == 0 ? 3 : 4, false);
        }
        _checkPage(firms[0], 0, 10, 5, 1);
        _checkPage(firms[0], 0, 2, 5, 4);
        _checkPage(firms[0], 2, 2, 3, 2);
        _checkPage(firms[0], 4, 2, 1, 1);
        assertEq(netroom.getRoomsOf(firms[0], 5, 2).length, 0);
        assertEq(netroom.getRoomsOf(firms[0], 99, 2).length, 0);
        assertEq(netroom.getRoomsOf(firms[0], 0, 0).length, 0);
        assertEq(netroom.getRoomsOf(firms[0], 1, type(uint256).max).length, 4);
        assertEq(netroom.getRoomsOf(stranger, 0, 10).length, 0);
        uint256[] memory some = netroom.getRoomsOf(firms[3], 0, 10);
        assertEq(some.length, 2);
        assertEq(some[0], 4);
        assertEq(some[1], 2);
    }

    /// A page must run down from `first` to `last` without gaps.
    function _checkPage(address who, uint256 skip, uint256 max, uint256 first, uint256 last) internal view {
        uint256[] memory ids = netroom.getRoomsOf(who, skip, max);
        assertEq(ids.length, first - last + 1);
        for (uint256 k; k < ids.length; ++k) {
            assertEq(ids[k], first - k);
        }
    }

    // --- events ---

    function _expect() internal {
        vm.expectEmit(true, true, true, true, address(netroom));
    }

    function test_eventsOfARoomThatSettles() public {
        address[] memory g = _group(4);
        uint64[][] memory m = _matrix(4);
        m[3][0] = 9 * USD;
        for (uint256 i; i < 4; ++i) {
            _give(firms[i], START_BALANCE);
            _approve(i);
        }
        uint64 deadline = uint64(block.timestamp + 1 days);
        _expect();
        emit Netroom.RoomOpened(1, stranger, g, deadline, true, bytes32("terms"));
        vm.prank(stranger);
        uint256 id = netroom.open(g, deadline, true, bytes32("terms"));

        for (uint256 i; i < 4; ++i) {
            (externalEuint64[] memory h, bytes memory p) = _encryptRow(new uint64[](3), firms[i]);
            _expect();
            emit Netroom.RowSubmitted(id, firms[i], uint32(i + 1));
            vm.prank(firms[i]);
            netroom.submit(id, h, p);
        }
        uint32 v = _version(id) + 1;
        _submit(id, m, 3);
        for (uint256 i; i < 4; ++i) {
            _expect();
            emit Netroom.Funded(id, firms[i]);
            vm.prank(firms[i]);
            netroom.fund(id, v);
        }
        _expect();
        emit Netroom.RoomClosed(id);
        vm.prank(firms[0]);
        netroom.settle(id);

        (bool ok, uint64 gross, uint64 net, bytes memory proof) = _publicTotals(id);
        _expect();
        emit Netroom.TotalsRecorded(id, true, 9 * USD, 9 * USD);
        netroom.recordTotals(id, ok, gross, net, proof);
    }

    function test_eventsOfARoomThatIsCalledOffAndCarriedOver() public {
        uint256 id = _readyRoom(3, false);
        _expect();
        emit Netroom.RoomUnwound(id, firms[1]);
        vm.prank(firms[1]);
        netroom.unwind(id);

        address[] memory g = _group(3);
        uint64 deadline = uint64(block.timestamp + 2 days);
        _expect();
        emit Netroom.RoomOpened(id + 1, firms[2], g, deadline, false, bytes32("terms"));
        _expect();
        emit Netroom.RoomCarriedOver(id, id + 1);
        vm.prank(firms[2]);
        netroom.rerun(id, 7, deadline);
    }

    function test_eventsOfAHeldPayout() public {
        uint256 id = _readyRoom(3, false);
        uint64[][] memory m = _matrix(3);
        m[0][1] = 25 * USD;
        _submitAll(id, m);
        _fundAll(id, 3);
        cusdc.setBlocked(firms[1], true);
        _expect();
        emit Netroom.PayoutHeld(id, firms[1]);
        _expect();
        emit Netroom.RoomClosed(id);
        vm.prank(firms[0]);
        netroom.settle(id);
        assertEq(decrypt(netroom.heldFor(firms[1]), address(netroom), keys[1]), 25 * USD);

        cusdc.setBlocked(firms[1], false);
        _expect();
        emit Netroom.HeldClaimed(firms[1]);
        vm.prank(firms[1]);
        netroom.claimHeld(firms[1]);
        assertEq(_balance(firms[1]), START_BALANCE + 25 * USD);
        assertEq(_balance(address(netroom)), 0);
    }
}
