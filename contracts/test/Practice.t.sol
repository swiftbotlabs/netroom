// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {euint64, externalEuint64} from "encrypted-types/EncryptedTypes.sol";
import {Vm} from "forge-std/Vm.sol";
import {Netroom} from "../src/Netroom.sol";
import {PracticeDesk, PracticePartner} from "../src/practice/PracticeDesk.sol";
import {Base} from "./Base.t.sol";

/// The practice room on testnet: one visitor, four pretend firms and free test money. Every visitor has to get
/// the run it asked for, whatever earlier visitors or strangers did to the pretend firms.
contract PracticeTest is Base {
    bytes32 internal constant TRIVIAL = keccak256("TrivialEncrypt(address,uint256,uint8,bytes32)");

    PracticeDesk internal desk;

    function setUp() public override {
        super.setUp();
        desk = new PracticeDesk(netroom);
    }

    // --- helpers ---

    function _start(uint256 who, bool shortfall) internal returns (uint256 id) {
        vm.prank(firms[who]);
        id = desk.start(shortfall);
    }

    /// The visitor's row in whole dollars: what it owes Alder, Birch, Cedar and Dune.
    function _row(uint64 a, uint64 b, uint64 c, uint64 d) internal pure returns (uint64[] memory row) {
        row = new uint64[](4);
        (row[0], row[1], row[2], row[3]) = (a * USD, b * USD, c * USD, d * USD);
    }

    /// Submits the visitor's row (the visitor always has seat 0) and funds.
    function _enter(uint256 id, uint256 who, uint64[] memory row) internal {
        (externalEuint64[] memory h, bytes memory p) = _encryptRow(row, firms[who]);
        vm.prank(firms[who]);
        netroom.submit(id, h, p);
        _approve(who);
        _fund(id, who);
    }

    /// A whole run with one firm short, up to closing. Returns whether the room settled.
    function _shortfallRun(uint256 who, uint64 toDune) internal returns (bool) {
        uint256 id = _start(who, true);
        _enter(id, who, _row(4_200, 0, 900, toDune));
        desk.partnersFund(id);
        vm.prank(firms[who]);
        netroom.settle(id);
        return _settled(id);
    }

    // --- the two runs ---

    function test_wholeRun() public {
        _start(0, false);
        uint256 id = _start(0, false);
        assertEq(_balance(firms[0]), 10_000 * USD);
        _enter(id, 0, _row(4_200, 0, 900, 0));
        desk.partnersFund(id);
        _settle(id);
        (bool ok, uint64 gross, uint64 net, bytes memory proof) = _publicTotals(id);
        assertTrue(ok);
        netroom.recordTotals(id, ok, gross, net, proof);
        assertGt(gross, 5 * net, "netting saves at least four fifths here");
    }

    function test_oneFirmCannotPay() public {
        uint256 id = _start(0, true);
        _enter(id, 0, _row(4_200, 0, 900, 0));
        desk.partnersFund(id);
        _settle(id);
        (bool ok, uint64 gross, uint64 net, bytes memory proof) = _publicTotals(id);
        assertFalse(ok);
        assertEq(gross, 0);
        assertEq(net, 0);
        netroom.recordTotals(id, ok, gross, net, proof);
        assertEq(_balance(firms[0]), 5_000 * USD);
        // The visitor paid, so it can see who did not: Dune, in seat 4.
        assertEq(decrypt(netroom.getSeat(id, 0).whoPaid, address(netroom), keys[0]), 15);

        vm.prank(firms[0]);
        uint256 again = netroom.rerun(id, 15, uint64(block.timestamp + 1 hours));
        _fund(again, 0);
        desk.partnersFund(again);
        _settle(again);
        (ok, gross, net,) = _publicTotals(again);
        assertTrue(ok);
        assertGt(gross, net);
    }

    /// Every debt lies between the base amount in the source and 1,023 dollars more.
    function test_drawnDebtsStayWithinTheirRange() public {
        for (uint256 run; run < 2; ++run) {
            uint256 id = _start(0, run == 1);
            uint64[4][4] memory base = [
                [uint64(0), 6_000, 800, 0],
                [uint64(900), 0, 6_400, 700],
                [uint64(0), 1_200, 0, 5_800],
                run == 1 ? [uint64(4_900), 4_400, 0, 600] : [uint64(3_300), 1_500, 0, 0]
            ];
            for (uint256 d = 1; d < 5; ++d) {
                for (uint256 k; k < 4; ++k) {
                    uint256 debt = plaintextOf(_line(id, d, k < d ? k : k + 1));
                    uint256 least = uint256(base[d - 1][k]) * USD;
                    assertGe(debt, least);
                    assertLe(debt, least + 1_023 * USD);
                }
            }
            address[] memory list = desk.partnerList();
            address[] memory members = netroom.getMembers(id);
            assertEq(members[0], firms[0]);
            for (uint256 i; i < 3; ++i) {
                assertEq(members[i + 1], list[i]);
            }
            assertEq(members[4], list[run == 1 ? 4 : 3]);
        }
    }

    // --- keeping the run where one firm is short honest ---

    /// A visitor that says it owes Dune a lot is right to see its own run settle. That money used to stay with
    /// Dune, and no later visitor saw a shortfall any more.
    function test_aVisitorsRunDoesNotEndTheShortfallForTheNext() public {
        assertFalse(_shortfallRun(0, 0));
        _give(firms[1], 100_000 * USD);
        assertTrue(_shortfallRun(1, 20_000), "netting at work");
        assertGt(_balance(address(desk.brokePartner())), 0, "Dune was paid");
        assertFalse(_shortfallRun(2, 0), "the next visitor gets the run it asked for");
        assertEq(_balance(address(desk.brokePartner())), 0);
    }

    /// Anyone can wrap free test money straight into the firm that is meant to be short.
    function test_aStrangerCannotEndTheShortfallWithTestMoney() public {
        for (uint256 who; who < 2; ++who) {
            usdc.mint(address(this), 1_000_000 * USD);
            usdc.approve(address(cusdc), 1_000_000 * USD);
            cusdc.wrap(address(desk.brokePartner()), 1_000_000 * USD);
            uint256 deskBefore = _balance(address(desk));
            assertFalse(_shortfallRun(who, 0));
            // The desk keeps what it swept up. Only the first run has a refill in between.
            if (who == 1) assertEq(_balance(address(desk)), deskBefore + 1_000_000 * USD - desk.GIFT());
        }
    }

    /// The visitor could work out Dune's net debt by raising its own debt to Dune round by round without ever
    /// paying. Now a visitor that does not pay learns nothing from any round.
    function test_aVisitorThatNeverPaysLearnsNothingAboutTheFirms() public {
        uint256 dunePaid;
        uint64[4] memory amounts = [uint64(1), 2_000, 8_000, 16_000];
        for (uint256 k; k < 4; ++k) {
            // Owing Alder 100,000 keeps the visitor short in every room.
            uint256 id = _start(0, true);
            _enter(id, 0, _row(100_000, 0, 0, amounts[k]));
            desk.partnersFund(id);
            _settle(id);
            if (plaintextOf(netroom.getSeat(id, 4).ok)) ++dunePaid;
            assertFalse(_canRead(netroom.getSeat(id, 4).ok, keys[0]));
            assertFalse(_canRead(netroom.getSeat(id, 4).toPay, keys[0]));
            assertEq(decrypt(netroom.getSeat(id, 0).whoPaid, address(netroom), keys[0]), 0);
            assertFalse(decrypt(netroom.getRoom(id).settledOk, address(netroom), keys[0]));
        }
        assertGt(dunePaid, 0, "the answer did change along the way");
        assertLt(dunePaid, 4);
    }

    // --- the desk's money and its limits ---

    /// 41 visitors that owe nothing, never settle and keep the firms' money waiting as long as they can. The
    /// firms still have enough for everyone until the next refill.
    function test_firmsNeverRunOutWithinARefill() public {
        uint256 lowest = type(uint256).max;
        for (uint256 k; k < desk.STARTS_PER_REFILL() + 1; ++k) {
            uint256 id = _start(0, false);
            _enter(id, 0, _row(0, 0, 0, 0));
            _unwind(id, 0);
            // Keep only the visitor, Birch and Dune, for the longest time allowed.
            vm.prank(firms[0]);
            uint256 again = netroom.rerun(id, 1 | 4 | 16, uint64(block.timestamp + 30 days));
            _fund(again, 0);
            desk.partnersFund(again);
            for (uint256 i; i < 4; ++i) {
                uint256 left = _balance(address(desk.partners(i)));
                if (left < lowest) lowest = left;
            }
        }
        assertGt(lowest, 500_000 * USD);
        assertEq(desk.startsLeft(), desk.STARTS_PER_REFILL() - 1, "refilled once in between");
    }

    /// The desk follows a room back to the one it started. Calling rooms off used to make that way as long as a
    /// visitor liked. Now a room that was called off is always carried over from the first one.
    function test_callingOffDoesNotMakeALongChain() public {
        uint256 first = _start(0, false);
        uint256 id = first;
        for (uint256 k; k < 10; ++k) {
            _unwind(id, 0);
            if (id != first) {
                vm.prank(firms[0]);
                vm.expectRevert(abi.encodeWithSelector(Netroom.CarryOverFrom.selector, first));
                netroom.rerun(id, 31, uint64(block.timestamp + 1 days));
            }
            vm.prank(firms[0]);
            id = netroom.rerun(first, 31, uint64(block.timestamp + 1 days));
            assertEq(netroom.getRoom(id).previous, first);
        }
        _enter(id, 0, _row(0, 0, 0, 0));
        desk.partnersFund(id);
        _settle(id);
        assertTrue(_settled(id));
    }

    /// Rooms that were not started by the desk get nothing from its firms, nor does anything carried over
    /// from them.
    function test_roomsTheDeskDidNotStartAreRefused() public {
        address[] memory group = new address[](3);
        group[0] = firms[0];
        group[1] = address(desk.partners(0));
        group[2] = address(desk.partners(1));
        uint256 id = netroom.open(group, uint64(block.timestamp + 1 hours), false, desk.TERMS());
        _unwind(id, 0);
        vm.prank(firms[0]);
        uint256 next = netroom.rerun(id, 7, uint64(block.timestamp + 1 hours));
        uint256[4] memory rooms = [id, next, 999, 0];
        for (uint256 k; k < 4; ++k) {
            vm.expectRevert(abi.encodeWithSelector(PracticeDesk.NotPractice.selector, rooms[k]));
            desk.partnersFund(rooms[k]);
        }
    }

    function test_firmsWaitForTheVisitor() public {
        uint256 id = _start(0, false);
        vm.expectRevert(PracticeDesk.VisitorFirst.selector);
        desk.partnersFund(id);
    }

    function test_onlyTheDeskMovesTheFirms() public {
        PracticePartner alder = desk.partners(0);
        uint256 id = _start(0, false);
        vm.startPrank(stranger);
        vm.expectRevert(PracticePartner.OnlyDesk.selector);
        alder.submit(id, new uint32[](4));
        vm.expectRevert(PracticePartner.OnlyDesk.selector);
        alder.fund(id, 4);
        vm.expectRevert(PracticePartner.OnlyDesk.selector);
        alder.empty();
        vm.stopPrank();
    }

    // --- limits of the example, all on testnet with test money ---

    /// Where the source has a zero, the firm owes nothing in about half of all rooms. Nothing on chain says in
    /// which: no line is a plain number, and no two lines share a ciphertext.
    function test_theFirmsZerosCannotBeToldApart() public {
        desk.refill();
        uint256 zeros;
        uint256 others;
        for (uint256 run; run < 4; ++run) {
            vm.recordLogs();
            uint256 id = _start(run, false);
            Vm.Log[] memory logs = vm.getRecordedLogs();
            for (uint256 d = 1; d < 5; ++d) {
                for (uint256 c; c < 5; ++c) {
                    if (c == d) continue;
                    euint64 line = _line(id, d, c);
                    for (uint256 k; k < logs.length; ++k) {
                        if (logs[k].topics[0] != TRIVIAL) continue;
                        (,, bytes32 plain) = abi.decode(logs[k].data, (uint256, uint8, bytes32));
                        assertTrue(plain != euint64.unwrap(line), "a debt is a plain number");
                    }
                    for (uint256 e = 1; e < 5; ++e) {
                        for (uint256 f; f < 5; ++f) {
                            if (e != f && (e != d || f != c)) {
                                assertTrue(
                                    euint64.unwrap(_line(id, e, f)) != euint64.unwrap(line),
                                    "shared ciphertext"
                                );
                            }
                        }
                    }
                    uint256 debt = plaintextOf(line);
                    if (debt == 0) ++zeros;
                    else if (debt < 512 * USD) revert("too small to be a draw");
                    else if (debt < 1_024 * USD && !_hasBase(d, c)) ++others;
                }
            }
        }
        assertEq(zeros + others, 4 * 7, "seven places without a base amount per room");
        assertGt(zeros, 0);
        assertGt(others, 0);
    }

    function _hasBase(uint256 d, uint256 c) internal pure returns (bool) {
        if (d == 1) return c == 2 || c == 3;
        if (d == 2) return c != 1;
        if (d == 3) return c == 1 || c == 4;
        return c == 0 || c == 1;
    }

    /// PRIVACY.md: the firms' base amounts are in the source and the totals are published, so outsiders can tell
    /// what the visitor owes in total to within 16,368 dollars. Practice rooms are for made-up numbers.
    function test_limit_outsidersCanEstimateWhatTheVisitorOwes() public {
        uint256 id = _start(0, false);
        _enter(id, 0, _row(4_200, 0, 900, 0));
        desk.partnersFund(id);
        _settle(id);
        (, uint64 gross,,) = _publicTotals(id);
        uint256 most = gross / USD - 26_600; // the sum of every base amount in the source
        assertGe(most, 5_100);
        assertLe(most, 5_100 + 16 * 1_023);
    }

    /// PRIVACY.md: a visitor that says it owes Dune enough sees its own run settle, also with only the gift.
    function test_limit_aVisitorCanTalkItsOwnShortfallAway() public {
        uint256 id = _start(0, true);
        _enter(id, 0, _row(0, 0, 0, 6_000));
        desk.partnersFund(id);
        _settle(id);
        assertTrue(_settled(id));
        assertFalse(_shortfallRun(1, 0), "but only its own");
    }

    /// PRIVACY.md: a visitor that funds and leaves keeps some of the firms' test money waiting until the deadline,
    /// which it can push to 30 days by carrying the room over.
    function test_limit_aVisitorCanKeepTheFirmsMoneyWaiting() public {
        uint256 id = _start(0, false);
        _enter(id, 0, _row(0, 0, 0, 0));
        _unwind(id, 0);
        vm.prank(firms[0]);
        id = netroom.rerun(id, 31, uint64(block.timestamp + 30 days));
        _fund(id, 0);
        desk.partnersFund(id);
        assertGt(_balance(address(netroom)), 0);
        uint64 deadline = netroom.getRoom(id).deadline;
        vm.warp(deadline - 1);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Netroom.MembersOnlyUntil.selector, deadline));
        netroom.settle(id);
        vm.warp(deadline);
        vm.prank(stranger);
        netroom.settle(id);
        assertEq(_balance(address(netroom)), 0);
    }
}
