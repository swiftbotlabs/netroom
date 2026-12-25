// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {euint64, externalEuint64} from "encrypted-types/EncryptedTypes.sol";
import {Base} from "./Base.t.sol";
import {Netroom} from "../src/Netroom.sol";

/// Starting again after a room that did not settle, without entering the debts a second time. Debts may never
/// be settled twice, and no member may spoil the second try for the others for good.
contract RerunTest is Base {
    /// All five firms of `_circle` except firm 2, the largest payer.
    uint256 internal constant WITHOUT_2 = 1 << 0 | 1 << 1 | 1 << 3 | 1 << 4;
    uint256 internal constant EVERYONE = type(uint256).max;

    // --- after a room that failed because one member was short ---

    function test_theOthersSettleWithoutTheShortMemberAndWithoutEnteringAnythingAgain() public {
        uint256 old = _failedCircle(false);
        uint256 id = _rerun(old, 0, WITHOUT_2);

        uint64[][] memory m = _between(_circle(), WITHOUT_2);
        uint256[] memory who = _seatsOf(5, WITHOUT_2);
        _assertLines(id, m);
        assertEq(netroom.getRoom(id).submitted, 15, "all four rows are there");

        _fundFirms(id, who);
        _settle(id);
        assertTrue(plaintextOf(netroom.getRoom(id).settledOk));
        _assertSettled(m, who);
        assertEq(_balance(firms[2]), 0, "the firm that was left out is not involved");
        assertEq(_balance(address(netroom)), 0);
    }

    function test_everyoneCanBeKeptOnceTheShortMemberHasTheMoney() public {
        uint256 old = _failedCircle(false);
        uint256 id = _rerun(old, 2, EVERYONE); // bits above the last seat are ignored
        assertEq(netroom.getMembers(id), netroom.getMembers(old));
        _give(firms[2], START_BALANCE);
        _fundAll(id, 5);
        _settle(id);
        _assertSettled(_circle(), _seatsOf(5, 31));
    }

    /// Otherwise two members could change what they say they owe and run the room again and again, to find out
    /// how much a third can pay. See PRIVACY.md.
    function test_aCarriedOverRowCannotBeChanged() public {
        uint256 id = _rerun(_failedCircle(false), 0, WITHOUT_2);
        assertEq(_version(id), 1);
        assertEq(netroom.getRoom(id).carried, 15);
        uint64[][] memory m = _between(_circle(), WITHOUT_2);
        for (uint256 seat; seat < 4; ++seat) {
            uint256 firm = _seatsOf(5, WITHOUT_2)[seat];
            (externalEuint64[] memory row, bytes memory proof) = _encryptRow(new uint64[](3), firms[firm]);
            vm.prank(firms[firm]);
            vm.expectRevert(Netroom.RowsAreFrozen.selector);
            netroom.submit(id, row, proof);
        }
        _assertLines(id, m);
    }

    // --- after a room that did settle ---

    function test_afterASettledRoomTheCopiesAreZeroAndMoveNothing() public {
        uint256 old = _readyRoom(5, false);
        _submitAll(old, _circle());
        _fundAll(old, 5);
        _settle(old);
        assertTrue(plaintextOf(netroom.getRoom(old).settledOk));
        uint256[] memory before = _balances(5);

        uint256 id = _rerun(old, 3, EVERYONE);
        _assertLines(id, _matrix(5));
        for (uint256 i; i < 5; ++i) {
            _fund(id, i);
            assertEq(_balance(firms[i]), before[i], "nothing is collected");
        }
        _settle(id);
        assertEq(_balances(5), before, "nothing is paid out");
        assertTrue(plaintextOf(netroom.getRoom(id).settledOk));
        assertEq(_balance(address(netroom)), 0);
    }

    // --- after an unwind ---

    function test_afterSomebodyNeverFundedTheRowsAreKept() public {
        uint256 old = _readyRoom(5, false);
        _submitAll(old, _circle());
        _fund(old, 0);
        _fund(old, 1);
        _unwind(old, 1);

        uint256 id = _rerun(old, 1, WITHOUT_2);
        uint64[][] memory m = _between(_circle(), WITHOUT_2);
        uint256[] memory who = _seatsOf(5, WITHOUT_2);
        _assertLines(id, m);
        _fundFirms(id, who);
        _settle(id);
        _assertSettled(m, who);
        assertEq(_balance(firms[2]), START_BALANCE);
    }

    function test_afterSomebodyNeverSubmittedOnlyTheMissingRowIsEntered() public {
        uint256 old = _readyRoom(5, false);
        uint64[][] memory m = _circle();
        for (uint256 i; i < 5; ++i) {
            if (i != 3) _submit(old, m, i);
        }
        _unwind(old, 0);

        uint256 id = _rerun(old, 0, EVERYONE);
        assertEq(netroom.getRoom(id).submitted, 31 - 8, "everybody but seat 3");
        uint32 version = _version(id);
        vm.expectRevert(Netroom.RowsMissing.selector);
        vm.prank(firms[0]);
        netroom.fund(id, version);

        _submit(id, m, 3);
        _assertLines(id, m);
        _fundAll(id, 5);
        _settle(id);
        _assertSettled(m, _seatsOf(5, 31));
    }

    function test_aRoomNobodyWroteInCanBeCarriedOverToo() public {
        uint256 old = _readyRoom(3, false);
        _unwind(old, 2);
        uint256 id = _rerun(old, 2, EVERYONE);
        assertEq(netroom.getRoom(id).submitted, 0);
        uint64[][] memory m = _matrix(3);
        m[0][2] = 12 * USD;
        _submitAll(id, m);
        _fundAll(id, 3);
        _settle(id);
        _assertSettled(m, _seatsOf(3, 7));
    }

    // --- who may do it, and when ---

    function test_oneCarryOverAtATime() public {
        uint256 old = _failedCircle(false);
        uint256 id = _rerun(old, 0, WITHOUT_2);
        _expectCarriedOver(old, id, 2);
        // Also not once the new room has closed, or the debts could be settled a second time.
        _fundFirms(id, _seatsOf(5, WITHOUT_2));
        _expectCarriedOver(old, id);
        _settle(id);
        assertTrue(_settled(id));
        _expectCarriedOver(old, id);
    }

    function test_onlyAKeptMember() public {
        uint256 old = _failedCircle(false);
        vm.expectRevert(Netroom.CallerNotKept.selector);
        vm.prank(firms[2]);
        netroom.rerun(old, WITHOUT_2, _tomorrow());
        vm.expectRevert(abi.encodeWithSelector(Netroom.NotMember.selector, stranger));
        vm.prank(stranger);
        netroom.rerun(old, WITHOUT_2, _tomorrow());
    }

    function test_notWhileTheRoomIsOpen() public {
        uint256 id = _readyRoom(5, false);
        _expectStillOpen(id);
        _submitAll(id, _circle());
        _fundAll(id, 5);
        _expectStillOpen(id);
        vm.warp(block.timestamp + 2 days);
        _expectStillOpen(id);
        _expectStillOpen(999); // a room that does not exist
    }

    function test_atLeastThreeMembersHaveToBeKept() public {
        uint256 old = _failedCircle(false);
        vm.startPrank(firms[0]);
        vm.expectRevert(abi.encodeWithSelector(Netroom.BadSize.selector, 1));
        netroom.rerun(old, 1, _tomorrow());
        vm.expectRevert(abi.encodeWithSelector(Netroom.BadSize.selector, 2));
        netroom.rerun(old, 3, _tomorrow());
        netroom.rerun(old, 7, _tomorrow());
        vm.stopPrank();
    }

    function test_theNewDeadlineFollowsTheSameRules() public {
        uint256 old = _failedCircle(false);
        uint64 late = uint64(block.timestamp + 31 days);
        vm.startPrank(firms[0]);
        vm.expectRevert(abi.encodeWithSelector(Netroom.BadDeadline.selector, block.timestamp));
        netroom.rerun(old, WITHOUT_2, uint64(block.timestamp));
        vm.expectRevert(abi.encodeWithSelector(Netroom.BadDeadline.selector, late));
        netroom.rerun(old, WITHOUT_2, late);
        vm.stopPrank();
    }

    // --- a carry-over that is called off ---

    /// Firm 4 never pays. It used to be able to call the room off, use up its only carry-over for a pointless
    /// room that lasts one second, and leave firms 2 and 3 without any room to go on from.
    function test_aMemberThatNeverFundedCannotUseUpTheCarryOver() public {
        uint256 id = _readyRoom(5, false);
        _submitAll(id, _circle());
        for (uint256 i; i < 4; ++i) {
            _fund(id, i);
        }
        vm.startPrank(firms[4]);
        netroom.unwind(id);
        uint256 dead = netroom.rerun(id, 1 | 2 | 16, uint64(block.timestamp + 1));
        vm.stopPrank();
        _expectCarriedOver(id, dead, 3);
        vm.warp(block.timestamp + 1);
        vm.prank(stranger); // its deadline is over, so anybody can clear it away
        netroom.unwind(dead);
        assertEq(netroom.getRoom(id).next, 0);
        _goOnWithoutFirm4(id, 2);
    }

    /// The same with a pointless room that lasts 30 days and in which firm 4 even funded.
    function test_aPointlessCarryOverCanBeCalledOffByAnyoneInIt() public {
        uint256 id = _readyRoom(5, false);
        _submitAll(id, _circle());
        vm.startPrank(firms[4]);
        netroom.unwind(id);
        uint256 junk = netroom.rerun(id, 1 | 2 | 16, uint64(block.timestamp + 30 days));
        netroom.fund(junk, 1);
        vm.stopPrank();
        _unwind(junk, 0);
        _goOnWithoutFirm4(id, 0);
        // The pointless room leads nowhere any more, not even for its own members.
        vm.expectRevert(abi.encodeWithSelector(Netroom.CarryOverFrom.selector, id));
        vm.prank(firms[0]);
        netroom.rerun(junk, 7, _tomorrow());
    }

    /// Firms 0 to 3 carry the room over and settle. After that nobody can carry it over again.
    function _goOnWithoutFirm4(uint256 id, uint256 caller) internal {
        uint256 good = _rerun(id, caller, 15);
        _fundAll(good, 4);
        _settle(good);
        assertTrue(_settled(good));
        _assertSettled(_between(_circle(), 15), _seatsOf(5, 15));
        assertEq(_balance(firms[4]), START_BALANCE);
        assertEq(_balance(address(netroom)), 0);
        vm.expectRevert(abi.encodeWithSelector(Netroom.AlreadyCarriedOver.selector, good));
        vm.prank(firms[4]);
        netroom.rerun(id, EVERYONE, _tomorrow());
    }

    /// Called off and carried over again as often as it takes: always from the same room, with the same debts,
    /// and settled once.
    function test_aRoomCanBeCarriedOverAgainAfterEveryCallOff() public {
        uint256 old = _failedCircle(false);
        for (uint256 round; round < 3; ++round) {
            uint256 id = _rerun(old, round, WITHOUT_2 | 1 << 2);
            assertEq(netroom.getRoom(old).next, id);
            assertEq(netroom.getRoom(id).previous, old);
            _assertLines(id, _circle());
            _fund(id, round);
            _unwind(id, 4);
            assertEq(netroom.getRoom(old).next, 0);
            assertEq(netroom.getRoom(id).previous, old, "apps can still show where it came from");
            vm.expectRevert(abi.encodeWithSelector(Netroom.CarryOverFrom.selector, old));
            vm.prank(firms[0]);
            netroom.rerun(id, EVERYONE, _tomorrow());
        }
        uint256 last = _rerun(old, 0, WITHOUT_2);
        _fundFirms(last, _seatsOf(5, WITHOUT_2));
        _settle(last);
        _assertSettled(_between(_circle(), WITHOUT_2), _seatsOf(5, WITHOUT_2));
        _expectCarriedOver(old, last);
    }

    /// Calling a room off only frees the room right before it, never one further back or an unrelated one.
    function test_callingOffFreesOnlyTheRoomBefore() public {
        uint256 first = _failedCircle(false);
        uint256 second = _rerun(first, 0, EVERYONE);
        _fundAll(second, 5); // firm 2 still has no money
        _settle(second);
        assertFalse(_settled(second));
        uint256 third = _rerun(second, 0, EVERYONE);
        uint256 unrelated = _open(5, false);
        _unwind(third, 1);
        assertEq(netroom.getRoom(first).next, second);
        assertEq(netroom.getRoom(second).next, 0);
        _unwind(unrelated, 1);
        assertEq(netroom.getRoom(first).next, second);
        _expectCarriedOver(first, second);
        uint256 again = _rerun(second, 0, WITHOUT_2);
        assertEq(netroom.getRoom(second).next, again);
    }

    /// ARCHITECTURE.md: a row that was missing in the old room and is entered in the new one can be changed like
    /// any other. It is lost if the new room is called off, because the next one starts from the old room.
    function test_limit_aRowEnteredLateIsLostWhenTheCarryOverIsCalledOff() public {
        uint256 old = _readyRoom(5, false);
        uint64[][] memory m = _circle();
        for (uint256 i = 1; i < 5; ++i) {
            _submit(old, m, i);
        }
        _unwind(old, 1);
        uint256 id = _rerun(old, 0, EVERYONE);
        assertEq(netroom.getRoom(id).carried, 30);
        m[0][1] = 1 * USD;
        _submit(id, m, 0);
        m[0][1] = 2 * USD;
        _submit(id, m, 0);
        _assertLines(id, m);
        _unwind(id, 3);
        assertEq(netroom.getRoom(_rerun(old, 0, EVERYONE)).submitted, 30);
    }

    /// ARCHITECTURE.md: three members working together can carry a room over among themselves. While it waits, the
    /// others cannot do it, and once it has closed they never can. They have to open a new room.
    function test_limit_threeMembersCanKeepTheOthersFromCarryingOver() public {
        uint256 id = _readyRoom(6, false);
        _submitAll(id, _matrix(6));
        _unwind(id, 3);
        uint256 theirs = _rerun(id, 3, 1 << 3 | 1 << 4 | 1 << 5);
        _expectCarriedOver(id, theirs);
        uint64 deadline = netroom.getRoom(theirs).deadline;
        vm.expectRevert(abi.encodeWithSelector(Netroom.MembersOnlyUntil.selector, deadline));
        vm.prank(firms[0]);
        netroom.unwind(theirs);

        uint256 snap = vm.snapshotState();
        vm.warp(deadline);
        _rerun(id, 0, 7); // over its deadline, anyone may replace it
        assertEq(uint8(netroom.getRoom(theirs).stage), uint8(Netroom.Stage.Unwound));
        vm.revertToState(snap);

        for (uint256 i = 3; i < 6; ++i) {
            _fund(theirs, i);
        }
        vm.prank(firms[3]);
        netroom.settle(theirs);
        vm.warp(deadline + 365 days);
        _expectCarriedOver(id, theirs);
    }

    /// Firm 4 was short and does not want to be left out. It used to be able to answer every call-off with a
    /// new carry-over of its own, before the others could start theirs.
    function test_theOthersReplaceAWaitingCarryOverInOneStep() public {
        uint256 id = _readyRoom(5, false);
        _submitAll(id, _circle());
        _unwind(id, 4);
        uint256 junk = _rerun(id, 4, EVERYONE);
        _fund(junk, 1); // somebody fell for it
        uint256 good = _rerun(id, 0, 15);
        assertEq(_balance(firms[1]), START_BALANCE, "refunded");
        assertEq(uint8(netroom.getRoom(junk).stage), uint8(Netroom.Stage.Unwound));
        assertEq(netroom.getRoom(id).next, good);

        // Firm 4 is not in that room, so it can neither call it off nor replace it.
        _expectCarriedOver(id, good, 4);
        uint64 deadline = netroom.getRoom(good).deadline;
        vm.expectRevert(abi.encodeWithSelector(Netroom.MembersOnlyUntil.selector, deadline));
        vm.prank(firms[4]);
        netroom.unwind(good);

        _fundAll(good, 4);
        _expectCarriedOver(id, good, 1); // everybody has paid in: nobody can replace it any more
        _settle(good);
        assertTrue(_settled(good));
        assertEq(_balance(address(netroom)), 0);
    }

    // --- what is carried over ---

    function test_theRoomsAreLinkedAndTheTermsCarriedOver() public {
        uint256 old = _failedCircle(true);
        vm.expectEmit(address(netroom));
        emit Netroom.RoomCarriedOver(old, old + 1);
        uint256 id = _rerun(old, 3, WITHOUT_2);

        Netroom.Room memory room = netroom.getRoom(id);
        assertEq(room.previous, old);
        assertEq(netroom.getRoom(old).next, id);
        assertEq(room.next, 0);
        assertEq(room.terms, bytes32("terms"));
        assertEq(room.opener, firms[3]);
        assertEq(room.deadline, _tomorrow());
        assertEq(room.funded, 0);
        assertEq(uint8(room.stage), uint8(Netroom.Stage.Open));

        uint256[] memory who = _seatsOf(5, WITHOUT_2);
        address[] memory members = netroom.getMembers(id);
        assertEq(members.length, 4);
        for (uint256 k; k < 4; ++k) {
            assertEq(members[k], firms[who[k]], "same order, without the gap");
        }
    }

    function test_theNewRoomIsListedForItsMembersOnly() public {
        uint256 old = _failedCircle(false);
        uint256 id = _rerun(old, 0, WITHOUT_2);
        uint256[] memory rooms = netroom.getRoomsOf(firms[4], 0, 10);
        assertEq(rooms.length, 2);
        assertEq(rooms[0], id, "newest first");
        assertEq(rooms[1], old);

        rooms = netroom.getRoomsOf(firms[2], 0, 10);
        assertEq(rooms.length, 1);
        assertEq(rooms[0], old);
    }

    function test_publishingIsInheritedButSwitchedOffUnderFourMembers() public {
        uint256 four = _rerun(_failedCircle(true), 0, WITHOUT_2);
        assertTrue(netroom.getRoom(four).publishTotals);
        uint256 three = _rerun(_failedCircle(true), 0, 1 << 0 | 1 << 1 | 1 << 3);
        assertFalse(netroom.getRoom(three).publishTotals);
        uint256 quiet = _rerun(_failedCircle(false), 0, WITHOUT_2);
        assertFalse(netroom.getRoom(quiet).publishTotals);

        uint256[] memory who = _seatsOf(5, WITHOUT_2);
        _fundFirms(four, who);
        _settle(four);
        (bool ok, uint64 gross, uint64 net, bytes memory proof) = _publicTotals(four);
        (uint256 wantGross, uint256 wantNet) = _totalsOf(_between(_circle(), WITHOUT_2));
        assertTrue(ok);
        assertEq(gross, wantGross, "only the debts between the four");
        assertEq(net, wantNet);
        netroom.recordTotals(four, ok, gross, net, proof);
    }

    // --- who can read the copies ---

    function test_onlyDebtorAndCreditorCanReadACopiedLineAfterARefund() public {
        uint256 id = _rerun(_failedCircle(false), 0, WITHOUT_2);
        _assertReaders(id, _seatsOf(5, WITHOUT_2), _between(_circle(), WITHOUT_2));
    }

    function test_onlyDebtorAndCreditorCanReadACopiedLineAfterAnUnwind() public {
        uint256 old = _readyRoom(5, false);
        _submitAll(old, _circle());
        _unwind(old, 0);
        uint256 id = _rerun(old, 0, WITHOUT_2);
        _assertReaders(id, _seatsOf(5, WITHOUT_2), _between(_circle(), WITHOUT_2));
    }

    function test_aMemberLeftOutCannotReadOrTakePartInTheNewRoom() public {
        uint256 id = _rerun(_failedCircle(false), 0, WITHOUT_2);
        uint256 left = 2;

        bytes memory notMember = abi.encodeWithSelector(Netroom.NotMember.selector, firms[left]);
        (externalEuint64[] memory h, bytes memory p) = _encryptRow(new uint64[](3), firms[left]);
        vm.expectRevert(notMember);
        vm.prank(firms[left]);
        netroom.submit(id, h, p);
        _give(firms[left], START_BALANCE);
        vm.expectRevert(notMember);
        vm.prank(firms[left]);
        netroom.fund(id, 1);
        bytes memory membersOnly = abi.encodeWithSelector(Netroom.MembersOnlyUntil.selector, _tomorrow());
        vm.expectRevert(membersOnly);
        vm.prank(firms[left]);
        netroom.unwind(id);

        _fundFirms(id, _seatsOf(5, WITHOUT_2));
        vm.expectRevert(membersOnly);
        vm.prank(firms[left]);
        netroom.settle(id);
        _settle(id);
        vm.expectRevert(notMember);
        vm.prank(firms[left]);
        netroom.rerun(id, EVERYONE, _tomorrow());

        // Nothing in the new room can be read with its key: not the lines, the seats or the outcome.
        assertFalse(_canRead(netroom.getRoom(id).settledOk, keys[left]));
        assertTrue(_canRead(netroom.getRoom(id).settledOk, keys[0]));
        euint64[] memory lines = netroom.getLines(id);
        for (uint256 k; k < lines.length; ++k) {
            if (euint64.unwrap(lines[k]) != 0) assertFalse(_canRead(lines[k], keys[left]));
        }
        for (uint256 seat; seat < 4; ++seat) {
            Netroom.Seat memory s = netroom.getSeat(id, seat);
            assertFalse(_canRead(s.toPay, keys[left]));
            assertFalse(_canRead(s.toReceive, keys[left]));
            assertFalse(_canRead(s.paidIn, keys[left]));
            assertFalse(_canRead(s.paidOut, keys[left]));
            assertFalse(_canRead(s.ok, keys[left]));
            assertFalse(_canRead(s.whoPaid, keys[left]));
        }
    }

    // --- more than one rerun ---

    function test_twoRerunsInARowSettleWithWhoeverIsLeft() public {
        uint256 first = _failedCircle(true);
        uint256 second = _rerun(first, 0, WITHOUT_2);

        // Firm 3 sits in seat 2 of the second room. It now moves its money away, so that room fails too.
        uint64 away = _balance(firms[3]);
        _moveAway(3, away);
        _fundFirms(second, _seatsOf(5, WITHOUT_2));
        _settle(second);
        assertFalse(plaintextOf(netroom.getRoom(second).settledOk));

        uint256 third = _rerun(second, 0, 1 << 0 | 1 << 1 | 1 << 3); // seats of the second room
        assertEq(netroom.getRoom(first).next, second);
        assertEq(netroom.getRoom(second).previous, first);
        assertEq(netroom.getRoom(second).next, third);
        assertEq(netroom.getRoom(third).previous, second);
        assertFalse(netroom.getRoom(third).publishTotals, "three are left");

        uint256 kept = 1 << 0 | 1 << 1 | 1 << 4;
        uint64[][] memory m = _between(_circle(), kept);
        uint256[] memory who = _seatsOf(5, kept);
        _assertLines(third, m);
        _assertReaders(third, who, m);
        _fundFirms(third, who);
        _settle(third);
        assertTrue(plaintextOf(netroom.getRoom(third).settledOk));
        _assertSettled(m, who);
        assertEq(_balance(address(netroom)), 0);
    }

    function test_afterOneRunSettledNoLaterRunCanMoveMoney() public {
        uint256 id = _failedCircle(false);
        id = _rerun(id, 0, WITHOUT_2);
        uint256[] memory who = _seatsOf(5, WITHOUT_2);
        _fundFirms(id, who);
        _settle(id);
        uint256[] memory before = _balances(5);

        for (uint256 round; round < 2; ++round) {
            id = _rerun(id, 0, EVERYONE);
            _assertLines(id, _matrix(4));
            _fundFirms(id, who);
            _settle(id);
            assertEq(_balances(5), before);
        }
    }

    /// Called off, carried over, refunded because one was short, carried over, settled, carried over once
    /// more: the debts are settled exactly once.
    function test_aLongChainSettlesOnce() public {
        uint64[][] memory m = _circle();
        uint256 id = _readyRoom(5, true);
        _submitAll(id, m);
        _fund(id, 0);
        _unwind(id, 1);
        id = _rerun(id, 1, EVERYONE);
        _moveAway(2, START_BALANCE); // firm 2 has to pay and cannot
        _fundAll(id, 5);
        _settle(id);
        assertFalse(_settled(id));
        assertEq(_balance(address(netroom)), 0);
        id = _rerun(id, 0, EVERYONE);
        _give(firms[2], START_BALANCE);
        _fundAll(id, 5);
        _settle(id);
        assertTrue(_settled(id));
        _assertSettled(m, _seatsOf(5, 31));
        id = _rerun(id, 0, EVERYONE);
        _fundAll(id, 5);
        _settle(id);
        assertTrue(_settled(id));
        _assertSettled(m, _seatsOf(5, 31));
        assertEq(_balance(address(netroom)), 0);
    }

    /// One member never entered its row, another one is left out.
    function test_aMissingRowAndAMemberLeftOutAtTheSameTime() public {
        uint64[][] memory m = _circle();
        uint256 old = _readyRoom(5, false);
        _submit(old, m, 0);
        _submit(old, m, 1);
        _submit(old, m, 3);
        _unwind(old, 0);
        uint256 id = _rerun(old, 0, 15 | 1 << 200);
        assertEq(netroom.getMembers(id).length, 4);
        assertEq(netroom.getRoom(id).submitted, 11, "seat 2 is missing");
        vm.expectRevert(Netroom.RowsMissing.selector);
        vm.prank(firms[0]);
        netroom.fund(id, 1);
        uint64[][] memory four = _between(m, 15);
        _submit(id, four, 2);
        _fundAll(id, 4);
        _settle(id);
        _assertSettled(four, _seatsOf(5, 15));
    }

    // --- helpers ---

    function _expectCarriedOver(uint256 id, uint256 next) internal {
        _expectCarriedOver(id, next, 1);
    }

    function _expectCarriedOver(uint256 id, uint256 next, uint256 caller) internal {
        vm.expectRevert(abi.encodeWithSelector(Netroom.AlreadyCarriedOver.selector, next));
        vm.prank(firms[caller]);
        netroom.rerun(id, EVERYONE, _tomorrow());
    }

    /// A closed room with the debts of `_circle` in which firm 2 had no money, so everybody was refunded.
    function _failedCircle(bool publishTotals) internal returns (uint256 id) {
        for (uint256 i; i < 5; ++i) {
            if (i != 2 && _balance(firms[i]) == 0) _give(firms[i], START_BALANCE);
            _approve(i);
        }
        id = _open(5, publishTotals);
        _submitAll(id, _circle());
        _fundAll(id, 5);
        _settle(id);
        assertFalse(plaintextOf(netroom.getRoom(id).settledOk));
        for (uint256 i; i < 5; ++i) {
            assertEq(_balance(firms[i]), i == 2 ? 0 : START_BALANCE);
        }
    }

    function _tomorrow() internal view returns (uint64) {
        return uint64(block.timestamp + 1 days);
    }

    function _rerun(uint256 id, uint256 caller, uint256 keep) internal returns (uint256) {
        vm.prank(firms[caller]);
        return netroom.rerun(id, keep, _tomorrow());
    }

    function _expectStillOpen(uint256 id) internal {
        vm.expectRevert(abi.encodeWithSelector(Netroom.StillOpen.selector, id));
        vm.prank(firms[0]);
        netroom.rerun(id, EVERYONE, _tomorrow());
    }

    function _moveAway(uint256 i, uint64 amount) internal {
        (externalEuint64 h, bytes memory p) = encryptUint64(amount, address(cusdc), firms[i]);
        vm.prank(firms[i]);
        cusdc.confidentialTransfer(stranger, h, p);
        assertEq(_balance(firms[i]), 0);
    }

    /// Submits `line` (one full matrix row) for firm `i`, which sits in seat `seat`.
    function _submitAs(uint256 id, uint256 i, uint64[] memory line, uint256 seat) internal {
        uint64[] memory row = new uint64[](line.length - 1);
        for (uint256 j; j < line.length; ++j) {
            if (j != seat) row[j < seat ? j : j - 1] = line[j];
        }
        (externalEuint64[] memory h, bytes memory p) = _encryptRow(row, firms[i]);
        vm.prank(firms[i]);
        netroom.submit(id, h, p);
    }

    function _fundFirms(uint256 id, uint256[] memory who) internal {
        for (uint256 k; k < who.length; ++k) {
            _fund(id, who[k]);
        }
    }

    function _balances(uint256 n) internal returns (uint256[] memory all) {
        all = new uint256[](n);
        for (uint256 i; i < n; ++i) {
            all[i] = _balance(firms[i]);
        }
    }

    function _assertLines(uint256 id, uint64[][] memory m) internal {
        euint64[] memory lines = netroom.getLines(id);
        uint256 n = m.length;
        assertEq(lines.length, n * n);
        for (uint256 d; d < n; ++d) {
            for (uint256 c; c < n; ++c) {
                if (d == c) assertEq(euint64.unwrap(lines[d * n + c]), bytes32(0));
                else assertEq(plaintextOf(lines[d * n + c]), m[d][c]);
            }
        }
    }

    /// Firm `who[k]` sits in seat k, started with START_BALANCE and now has its net result on top.
    function _assertSettled(uint64[][] memory m, uint256[] memory who) internal {
        for (uint256 k; k < who.length; ++k) {
            (uint256 toPay, uint256 toReceive) = _net(m, k);
            assertEq(_balance(firms[who[k]]), START_BALANCE + toReceive - toPay);
        }
    }

    /// Tries every line of the room with every firm's key and with a stranger's.
    function _assertReaders(uint256 id, uint256[] memory who, uint64[][] memory m) internal {
        euint64[] memory lines = netroom.getLines(id);
        uint256 n = who.length;
        for (uint256 d; d < n; ++d) {
            for (uint256 c; c < n; ++c) {
                if (d == c) continue;
                euint64 line = lines[d * n + c];
                for (uint256 i; i < 5; ++i) {
                    bool party = i == who[d] || i == who[c];
                    assertEq(_canRead(line, keys[i]), party);
                    if (party) assertEq(decrypt(line, address(netroom), keys[i]), m[d][c]);
                }
                assertFalse(_canRead(line, strangerKey));
            }
        }
    }
}
