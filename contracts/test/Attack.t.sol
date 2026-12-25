// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {FHE, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig, ZamaConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {ERC7984} from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {Base} from "./Base.t.sol";
import {TestConfidentialUSDC} from "./mocks/Tokens.sol";
import {Netroom} from "../src/Netroom.sol";

/// The errors of Zama's own contracts that these tests expect.
interface IHostErrors {
    error InvalidSigner(address signerRecovered);
    error KMSInvalidSigner(address invalidSigner);
    error HCUTransactionLimitExceeded();
    error HCUTransactionDepthLimitExceeded();
    error HCUBlockLimitExceeded();
}

/// A company treasury that knows how to take part in a room, but nothing else.
contract Treasury is ZamaBscConfig {
    Netroom private immutable _netroom;

    constructor(Netroom netroom) {
        _netroom = netroom;
        netroom.token().setOperator(address(netroom), type(uint48).max);
    }

    /// Says that it owes the first member `amount` and the second nothing.
    function enter(uint256 roomId, uint64 amount) external {
        externalEuint64[] memory row = new externalEuint64[](2);
        euint64 value = FHE.asEuint64(amount);
        FHE.allowTransient(value, address(_netroom));
        row[0] = FHE.toExternal(value);
        _netroom.submit(roomId, row, "");
    }

    function fund(uint256 roomId, uint32 version) external {
        _netroom.fund(roomId, version);
    }
}

/// Somebody tries to cheat, and what stops them. At the end, as test_limit_..., what a member or the token can
/// still do to a room. None of it takes or traps money.
contract AttackTest is Base {
    uint64 internal constant HUGE = type(uint64).max;

    // --- entries built to overflow ---

    function test_hugeDebtsAreCutAndCannotWrapTheDebtorsTotal() public {
        uint256 n = 10;
        uint256 id = _readyRoom(n, false);
        uint64[][] memory m = _small(n);
        for (uint256 j = 1; j < n; ++j) {
            m[0][j] = HUGE;
        }
        _submitAll(id, m);
        _fundAll(id, n);

        uint256 owes = (n - 1) * uint256(netroom.MAX_LINE());
        uint256 owed = (n - 1) * 100 * USD;
        assertEq(plaintextOf(netroom.getSeat(id, 0).toPay), owes - owed, "nine cut lines, no wrap");
        _settle(id);

        assertFalse(plaintextOf(netroom.getRoom(id).settledOk));
        _assertEveryoneHas(n, START_BALANCE);
    }

    function test_hugeDebtsCannotWrapACreditorsTotal() public {
        uint256 n = 10;
        uint256 id = _readyRoom(n, false);
        uint64[][] memory m = _small(n);
        for (uint256 i = 1; i < n; ++i) {
            m[i][0] = HUGE;
        }
        _submitAll(id, m);
        _fundAll(id, n);

        uint256 owes = (n - 1) * 100 * USD;
        uint256 owed = (n - 1) * uint256(netroom.MAX_LINE());
        assertEq(plaintextOf(netroom.getSeat(id, 0).toReceive), owed - owes, "nine cut lines, no wrap");
        assertEq(plaintextOf(netroom.getSeat(id, 0).toPay), 0);
        _settle(id);

        assertFalse(plaintextOf(netroom.getRoom(id).settledOk));
        _assertEveryoneHas(n, START_BALANCE);
    }

    function test_everyCellHugeStillAddsUpExactly() public {
        uint256 n = 10;
        uint256 id = _readyRoom(n, true);
        uint64[][] memory m = _matrix(n);
        for (uint256 i; i < n; ++i) {
            for (uint256 j; j < n; ++j) {
                if (i != j) m[i][j] = HUGE;
            }
        }
        _submitAll(id, m);
        _fundAll(id, n);
        _settle(id);

        // Every firm owes exactly what it is owed, so this room does settle, and moves nothing.
        (bool ok, uint64 gross, uint64 net,) = _publicTotals(id);
        assertTrue(ok);
        assertEq(gross, n * (n - 1) * uint256(netroom.MAX_LINE()), "ninety cut lines, no wrap");
        assertEq(net, 0);
        _assertEveryoneHas(n, START_BALANCE);
    }

    /// The largest amounts really move: one firm is due 81 cut lines and everybody else can pay.
    function test_largestDebtsSettleWithoutWrapping() public {
        uint256 n = 10;
        uint64 line = netroom.MAX_LINE();
        uint64[][] memory m = _matrix(n);
        for (uint256 i; i < 9; ++i) {
            for (uint256 j; j < n; ++j) {
                if (i != j) m[i][j] = HUGE; // firm 9 owes nothing and everybody owes it
            }
        }
        deal(address(usdc), address(this), uint256(2 * line) * n);
        for (uint256 i; i < n; ++i) {
            usdc.transfer(firms[i], 2 * line);
            vm.startPrank(firms[i]);
            usdc.approve(address(cusdc), 2 * line);
            cusdc.wrap(firms[i], 2 * line);
            vm.stopPrank();
            _approve(i);
        }
        uint256 id = _open(n, true);
        _submitAll(id, m);
        _fundAll(id, n);
        _settle(id);
        assertTrue(_settled(id));
        assertEq(plaintextOf(netroom.getRoom(id).gross), uint256(line) * 81);
        assertEq(plaintextOf(netroom.getRoom(id).net), uint256(line) * 9);
        for (uint256 i; i < 9; ++i) {
            assertEq(_balance(firms[i]), line);
        }
        assertEq(_balance(firms[9]), uint256(line) * 11);
        assertEq(_balance(address(netroom)), 0);
    }

    // --- using encrypted values that belong to somebody else ---

    function test_memberCannotEnterSomebodyElsesHandles() public {
        uint256 id = _readyRoom(5, false);
        uint64[] memory row = new uint64[](4);
        row[1] = 123_456_789;
        (externalEuint64[] memory h, bytes memory proof) = _encryptRow(row, firms[1]);

        // Copying the row, with its proof, before or after its owner enters it: the proof names the member it
        // was made for.
        vm.prank(firms[0]);
        vm.expectPartialRevert(IHostErrors.InvalidSigner.selector);
        netroom.submit(id, h, proof);
        vm.prank(firms[1]);
        netroom.submit(id, h, proof);
        vm.prank(firms[0]);
        vm.expectPartialRevert(IHostErrors.InvalidSigner.selector);
        netroom.submit(id, h, proof);

        // Without the proof, a handle can only be entered by somebody who may already read it.
        vm.prank(firms[0]);
        vm.expectRevert(
            abi.encodeWithSelector(
                FHE.SenderNotAllowedToUseHandle.selector, externalEuint64.unwrap(h[0]), firms[0]
            )
        );
        netroom.submit(id, h, "");
        _expectRowRefused(id, 0, euint64.unwrap(_line(id, 1, 2)), 4);
    }

    /// Entering another member's result as a debt, in any room, would show it to whoever that debt names.
    function test_memberCannotEnterAnothersResultsAsADebt() public {
        uint256 id = _readyRoom(4, true);
        _submitAll(id, _small(4));
        _fundAll(id, 4);
        uint256 other = _open(3, false);
        Netroom.Seat memory s = netroom.getSeat(id, 0);
        _expectRowRefused(other, 1, euint64.unwrap(s.toPay), 2);
        _expectRowRefused(other, 1, euint64.unwrap(s.toReceive), 2);
        _expectRowRefused(other, 1, euint64.unwrap(s.paidIn), 2);
        _expectRowRefused(other, 1, euint64.unwrap(netroom.getRoom(id).gross), 2);
        _expectRowRefused(other, 1, euint64.unwrap(netroom.getRoom(id).net), 2);
        _expectRowRefused(other, 1, euint64.unwrap(cusdc.confidentialBalanceOf(firms[0])), 2);
    }

    /// Firm i tries to enter `handle` as each of its debts.
    function _expectRowRefused(uint256 id, uint256 i, bytes32 handle, uint256 length) internal {
        assertNotEq(handle, bytes32(0));
        externalEuint64[] memory row = new externalEuint64[](length);
        for (uint256 k; k < length; ++k) {
            row[k] = externalEuint64.wrap(handle);
        }
        vm.prank(firms[i]);
        vm.expectRevert(abi.encodeWithSelector(FHE.SenderNotAllowedToUseHandle.selector, handle, firms[i]));
        netroom.submit(id, row, "");
    }

    function test_inputMadeForOneNetroomRevertsOnAnother() public {
        uint256 id = _readyRoom(3, false);
        Netroom other = new Netroom(cusdc);
        uint256 otherId = other.open(_group(3), uint64(block.timestamp + 1 days), false, "");
        (externalEuint64[] memory h, bytes memory p) = _encryptRow(new uint64[](2), firms[0]);

        vm.expectPartialRevert(IHostErrors.InvalidSigner.selector);
        vm.prank(firms[0]);
        other.submit(otherId, h, p);

        // The same input is fine where it was meant to go.
        vm.prank(firms[0]);
        netroom.submit(id, h, p);
    }

    function test_enteringAHandleYouCannotReadReverts() public {
        uint256 id = _readyRoom(3, false);
        _submitAll(id, _small(3));
        euint64 between0And1 = netroom.getLines(id)[1];
        externalEuint64[] memory row = new externalEuint64[](2);
        row[0] = FHE.toExternal(between0And1);

        vm.expectRevert(
            abi.encodeWithSelector(FHE.SenderNotAllowedToUseHandle.selector, between0And1, firms[2])
        );
        vm.prank(firms[2]);
        netroom.submit(id, row, "");

        // The creditor of that debt can read it, so it may use it.
        vm.prank(firms[1]);
        netroom.submit(id, row, "");
    }

    // --- forging the published totals ---

    function test_forgedTotalsRevert() public {
        uint256 id = _closedPublicRoom(_circle());
        (bool ok, uint64 gross, uint64 net, bytes memory proof) = _publicTotals(id);
        assertTrue(ok);
        assertNotEq(gross, net);

        _expectForgeryRejected(id, false, gross, net, proof);
        _expectForgeryRejected(id, ok, gross + 1, net, proof);
        _expectForgeryRejected(id, ok, gross, net - 1, proof);
        _expectForgeryRejected(id, ok, net, gross, proof); // swapped
        vm.expectRevert(FHE.EmptyDecryptionProof.selector);
        netroom.recordTotals(id, ok, gross, net, "");

        netroom.recordTotals(id, ok, gross, net, proof);
        assertEq(netroom.getTotals(id).gross, gross);
        assertEq(netroom.getTotals(id).net, net);
    }

    function test_proofFromAnotherRoomReverts() public {
        // Same debts, so even the values are the same. Only the room differs.
        uint256 first = _closedPublicRoom(_circle());
        uint256 second = _closedPublicRoom(_circle());
        (bool ok, uint64 gross, uint64 net, bytes memory proof) = _publicTotals(first);
        (bool ok2, uint64 gross2, uint64 net2, bytes memory proof2) = _publicTotals(second);
        assertEq(gross, gross2);
        assertEq(net, net2);

        _expectForgeryRejected(second, ok, gross, net, proof);
        netroom.recordTotals(second, ok2, gross2, net2, proof2);
        netroom.recordTotals(first, ok, gross, net, proof);
    }

    // --- a member the token refuses to pay ---

    function test_blockedCreditorDoesNotStopTheOthersAndCanClaimLater() public {
        uint256 id = _readyRoom(5, false);
        uint64[][] memory m = _circle();
        _submitAll(id, m);
        _fundAll(id, 5);
        cusdc.setBlocked(firms[4], true);
        vm.expectEmit(address(netroom));
        emit Netroom.PayoutHeld(id, firms[4]);
        _settle(id);

        assertTrue(plaintextOf(netroom.getRoom(id).settledOk));
        for (uint256 i; i < 4; ++i) {
            _assertSettledBalance(m, i);
        }
        (, uint256 due) = _net(m, 4);
        assertGt(due, 0);
        assertEq(_balance(firms[4]), START_BALANCE);
        assertEq(_balance(address(netroom)), due);
        assertEq(decrypt(netroom.heldFor(firms[4]), address(netroom), keys[4]), due);
        for (uint256 i; i < 4; ++i) {
            assertFalse(_canRead(netroom.heldFor(firms[4]), keys[i]), "only the member itself");
        }
        assertFalse(_canRead(netroom.heldFor(firms[4]), strangerKey));

        _checkClaim(4, START_BALANCE + due);
    }

    function test_blockedMembersRefundIsHeldInAnUnwind() public {
        uint256 id = _readyRoom(5, false);
        uint64[][] memory m = _circle();
        _submitAll(id, m);
        for (uint256 i; i < 4; ++i) {
            _fund(id, i);
        }
        (uint256 paid,) = _net(m, 2);
        assertGt(paid, 0);
        cusdc.setBlocked(firms[2], true);
        vm.expectEmit(address(netroom));
        emit Netroom.PayoutHeld(id, firms[2]);
        vm.prank(firms[0]);
        netroom.unwind(id);

        for (uint256 i; i < 5; ++i) {
            assertEq(_balance(firms[i]), i == 2 ? START_BALANCE - paid : START_BALANCE);
        }
        assertEq(decrypt(netroom.heldFor(firms[2]), address(netroom), keys[2]), paid);
        _checkClaim(2, START_BALANCE);
    }

    function test_blockedMembersRefundIsHeldWhenSomebodyWasShort() public {
        uint256 id = _readyRoom(5, false);
        uint64[][] memory m = _circle();
        m[0][1] = 5 * START_BALANCE; // more than firm 0 has
        _submitAll(id, m);
        _fundAll(id, 5);
        (uint256 paid,) = _net(m, 2);
        cusdc.setBlocked(firms[2], true);
        _settle(id);

        assertFalse(plaintextOf(netroom.getRoom(id).settledOk));
        assertEq(decrypt(netroom.heldFor(firms[2]), address(netroom), keys[2]), paid);
        _checkClaim(2, START_BALANCE);
    }

    function test_amountsHeldFromTwoRoomsAddUp() public {
        uint256 first = _readyRoom(5, false);
        uint256 second = _open(5, false);
        uint64[][] memory m = _circle();
        uint64[][] memory m2 = _matrix(5);
        m2[0][4] = 77 * USD;
        _submitAll(first, m);
        _submitAll(second, m2);
        _fundAll(first, 5);
        _fundAll(second, 5);
        (, uint256 due) = _net(m, 4);

        cusdc.setBlocked(firms[4], true);
        _settle(first);
        assertEq(decrypt(netroom.heldFor(firms[4]), address(netroom), keys[4]), due);
        _settle(second);
        assertEq(decrypt(netroom.heldFor(firms[4]), address(netroom), keys[4]), due + 77 * USD);
        assertFalse(_canRead(netroom.heldFor(firms[4]), keys[0]));
        _checkClaim(4, START_BALANCE + due + 77 * USD);
    }

    /// When the token refuses the only member that funded, nobody used to be able to end the room or carry it
    /// over, not even after the deadline.
    function test_roomEndsAlsoWhenTheOnlyRefundIsRefused() public {
        uint256 id = _readyRoom(4, false);
        uint64[][] memory m = _matrix(4);
        m[0][1] = 50 * USD;
        _submitAll(id, m);
        _fund(id, 0);
        cusdc.setBlocked(firms[0], true);
        uint256 snap = vm.snapshotState();
        vm.expectEmit(address(netroom));
        emit Netroom.PayoutHeld(id, firms[0]);
        _unwind(id, 1);
        vm.prank(firms[1]);
        netroom.rerun(id, 14, uint64(block.timestamp + 1 days));
        _checkClaim(0, START_BALANCE);

        vm.revertToState(snap);
        vm.warp(netroom.getRoom(id).deadline);
        vm.prank(stranger);
        netroom.unwind(id);
        _checkClaim(0, START_BALANCE);
    }

    // --- the token is paused ---

    function test_settleWaitsWhileTheTokenIsPaused() public {
        uint256 id = _readyRoom(5, false);
        uint64[][] memory m = _circle();
        _submitAll(id, m);
        _fundAll(id, 5);

        cusdc.setPaused(true);
        vm.expectRevert(Netroom.TokenUnavailable.selector);
        _settle(id);
        assertEq(uint8(netroom.getRoom(id).stage), uint8(Netroom.Stage.Open));
        _assertNothingHeld(5);

        cusdc.setPaused(false);
        _settle(id);
        for (uint256 i; i < 5; ++i) {
            _assertSettledBalance(m, i);
        }
        assertEq(_balance(address(netroom)), 0);
    }

    function test_unwindWhileTheTokenIsPausedKeepsTheRefundsForLater() public {
        uint256 id = _readyRoom(5, false);
        uint64[][] memory m = _circle();
        _submitAll(id, m);
        _fund(id, 0);
        _fund(id, 2);
        _fund(id, 4);

        cusdc.setPaused(true);
        _unwind(id, 1);
        assertEq(uint8(netroom.getRoom(id).stage), uint8(Netroom.Stage.Unwound));
        for (uint256 i; i < 5; ++i) {
            (uint256 toPay,) = _net(m, i);
            assertEq(_held(firms[i]), i % 2 == 0 ? toPay : 0, "exactly what it paid in");
        }

        cusdc.setPaused(false);
        for (uint256 i; i < 5; i += 2) {
            vm.prank(firms[i]);
            netroom.claimHeld(firms[i]);
        }
        _assertEveryoneHas(5, START_BALANCE);
    }

    /// Another member calls the room off while the token is paused, so the refund has to wait. The treasury has
    /// no way to call `claimHeld`; anybody else can do it for the treasury.
    function test_aContractThatCannotClaimStillGetsItsRefund() public {
        Treasury treasury = new Treasury(netroom);
        _give(address(treasury), START_BALANCE);
        address[] memory group = _group(3);
        group[2] = address(treasury);
        uint256 id = netroom.open(group, uint64(block.timestamp + 1 days), false, 0);
        _submit(id, _matrix(3), 0);
        _submit(id, _matrix(3), 1);
        treasury.enter(id, 250_000 * USD);
        treasury.fund(id, _version(id));
        assertEq(_balance(address(treasury)), START_BALANCE - 250_000 * USD);

        cusdc.setPaused(true);
        _unwind(id, 1);
        cusdc.setPaused(false);
        assertEq(_held(address(treasury)), 250_000 * USD);
        vm.prank(stranger);
        netroom.claimHeld(address(treasury));
        assertEq(_balance(address(treasury)), START_BALANCE);
        assertEq(_balance(address(netroom)), 0);
    }

    function test_unwindBeforeAnyMoneyArrivedWorksWhileTheTokenIsPaused() public {
        uint256 id = _readyRoom(3, false);
        cusdc.setPaused(true);
        vm.prank(firms[0]);
        netroom.unwind(id);
        assertEq(uint8(netroom.getRoom(id).stage), uint8(Netroom.Stage.Unwound));
    }

    // --- two rooms on one contract ---

    function test_aFailedRoomNeverTouchesAnotherRoomsMoney() public {
        uint256 good = _readyRoom(5, false);
        uint256 bad = _open(5, false);
        uint64[][] memory m = _circle();
        uint64[][] memory broken = _circle();
        broken[1][0] = 9 * START_BALANCE; // firm 1 cannot pay this
        _submitAll(good, m);
        _submitAll(bad, broken);
        for (uint256 i; i < 5; ++i) {
            _fund(good, i);
            _fund(bad, i);
        }
        (, uint256 collected) = _totalsOf(m);

        _settle(bad);
        assertFalse(plaintextOf(netroom.getRoom(bad).settledOk));
        assertEq(_balance(address(netroom)), collected, "the good room's money is still there");

        _settle(good);
        assertTrue(plaintextOf(netroom.getRoom(good).settledOk));
        for (uint256 i; i < 5; ++i) {
            _assertSettledBalance(m, i);
        }
        assertEq(_balance(address(netroom)), 0);
    }

    function test_anUnwoundRoomNeverTouchesAnotherRoomsMoney() public {
        uint256 good = _readyRoom(5, false);
        uint256 late = _open(5, false);
        uint64[][] memory m = _circle();
        _submitAll(good, m);
        _submitAll(late, m);
        _fundAll(good, 5);
        _fund(late, 2); // firm 2 is the largest payer
        (, uint256 collected) = _totalsOf(m);
        (uint256 paid,) = _net(m, 2);
        assertEq(_balance(address(netroom)), collected + paid);

        vm.prank(firms[4]);
        netroom.unwind(late);
        assertEq(_balance(address(netroom)), collected);
        _settle(good);
        for (uint256 i; i < 5; ++i) {
            _assertSettledBalance(m, i);
        }
    }

    // --- the operator right ---

    /// Every member lets Netroom move its tokens. Only the member itself can make Netroom use that.
    function test_onlyAMembersOwnCallTakesItsMoney() public {
        uint256 id = _readyRoom(3, false);
        _submitAll(id, _small(3));
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Netroom.NotMember.selector, stranger));
        netroom.fund(id, 3);
        _fund(id, 1);
        _fund(id, 2);
        assertEq(_balance(firms[0]), START_BALANCE, "firm 0 has to pay, but has not called");
        _fund(id, 0);
        assertEq(_balance(firms[0]), START_BALANCE - 50 * USD);
        _fund(id, 0);
        assertEq(_balance(firms[0]), START_BALANCE - 50 * USD, "once is enough");
    }

    // --- closing at the wrong time, or twice ---

    function test_nobodyCanSettleBeforeEveryoneFunded() public {
        uint256 id = _readyRoom(5, false);
        _submitAll(id, _circle());
        for (uint256 i; i < 4; ++i) {
            vm.expectRevert(Netroom.NotEveryoneFunded.selector);
            _settle(id);
            _fund(id, i);
        }
        vm.expectRevert(Netroom.NotEveryoneFunded.selector);
        _settle(id);

        // Not even after the deadline: then the only way out is a refund.
        vm.warp(block.timestamp + 2 days);
        vm.expectRevert(Netroom.NotEveryoneFunded.selector);
        vm.prank(stranger);
        netroom.settle(id);
        vm.prank(stranger);
        netroom.unwind(id);
        _assertEveryoneHas(5, START_BALANCE);
    }

    function test_aClosedRoomCannotPayAgain() public {
        uint256 id = _readyRoom(3, false);
        _submitAll(id, _small(3));
        _fundAll(id, 3);
        _give(address(netroom), 1_000 * USD); // money it could wrongly hand out
        _settle(id);

        bytes memory notOpen = abi.encodeWithSelector(Netroom.NotOpen.selector, id);
        vm.expectRevert(notOpen);
        _settle(id);
        vm.expectRevert(notOpen);
        vm.prank(firms[0]);
        netroom.unwind(id);
        vm.expectRevert(notOpen);
        vm.prank(firms[0]);
        netroom.fund(id, 3);
        assertEq(_balance(address(netroom)), 1_000 * USD);
    }

    // --- what is still possible ---

    /// ARCHITECTURE.md: until somebody funds, a member can keep changing its row, and every change makes the others check
    /// and agree again. They can call the room off and go on without it.
    function test_limit_aMemberCanKeepTheOthersFromFundingByChangingItsRow() public {
        uint256 id = _readyRoom(4, false);
        uint64[][] memory m = _small(4);
        _submitAll(id, m);
        for (uint256 round; round < 3; ++round) {
            uint32 checked = _version(id);
            _submit(id, m, 2);
            vm.prank(firms[0]);
            vm.expectRevert(abi.encodeWithSelector(Netroom.RowsChanged.selector, checked + 1));
            netroom.fund(id, checked);
        }
        _unwind(id, 0);
        vm.prank(firms[0]);
        id = netroom.rerun(id, 1 | 2 | 8, uint64(block.timestamp + 1 days));
        _fund(id, 0);
        assertEq(netroom.getRoom(id).funded, 1);
    }

    /// ARCHITECTURE.md: a member that was short can only top up until somebody closes the room, and any member may do
    /// that right after the last one has funded.
    function test_limit_theRoomCanCloseBeforeAShortMemberTopsUp() public {
        for (uint256 i; i < 3; ++i) {
            _approve(i);
        }
        uint256 id = _open(3, false);
        uint64[][] memory m = _matrix(3);
        m[0][1] = 10 * USD;
        _submitAll(id, m);
        _fundAll(id, 3);
        _give(firms[0], 10 * USD);
        vm.prank(firms[2]);
        netroom.settle(id);
        assertFalse(_settled(id));
        vm.prank(firms[0]);
        vm.expectRevert(abi.encodeWithSelector(Netroom.NotOpen.selector, id));
        netroom.fund(id, 3);
        assertEq(_balance(firms[0]), 10 * USD, "it still has its money");
    }

    /// ARCHITECTURE.md: tokens sent to Netroom by a plain transfer belong to no room and cannot come back.
    function test_limit_aPlainTransferToNetroomIsLost() public {
        _give(firms[0], 10 * USD);
        euint64 all = cusdc.confidentialBalanceOf(firms[0]);
        vm.prank(firms[0]);
        cusdc.confidentialTransfer(address(netroom), all);
        vm.expectRevert(Netroom.NothingHeld.selector);
        netroom.claimHeld(firms[0]);
        uint256 id = _readyRoom(3, false);
        _submitAll(id, _small(3));
        _fundAll(id, 3);
        _settle(id);
        assertEq(_balance(address(netroom)), 10 * USD, "no room pays it out");
    }

    // --- helpers ---

    /// Everyone owes everyone 100 dollars, plus a bit so that seat 0 pays and the last seat receives.
    function _small(uint256 n) internal pure returns (uint64[][] memory m) {
        m = _matrix(n);
        for (uint256 i; i < n; ++i) {
            for (uint256 j; j < n; ++j) {
                if (i != j) m[i][j] = 100 * USD;
            }
        }
        if (n < 10) m[0][n - 1] += 50 * USD;
    }

    /// A closed five-firm room that chose to publish. The firms get fresh money first.
    function _closedPublicRoom(uint64[][] memory m) internal returns (uint256 id) {
        id = _readyRoom(5, true);
        _submitAll(id, m);
        _fundAll(id, 5);
        _settle(id);
    }

    function _expectForgeryRejected(uint256 id, bool ok, uint64 gross, uint64 net, bytes memory proof)
        internal
    {
        vm.expectPartialRevert(IHostErrors.KMSInvalidSigner.selector);
        netroom.recordTotals(id, ok, gross, net, proof);
    }

    /// Firm i has money waiting and is still blocked. Anyone can have it sent, but only to firm i, and once.
    function _checkClaim(uint256 i, uint256 expected) internal {
        vm.expectRevert(abi.encodeWithSelector(TestConfidentialUSDC.Blocked.selector, firms[i]));
        vm.prank(firms[i]);
        netroom.claimHeld(firms[i]);

        cusdc.setBlocked(firms[i], false);
        vm.expectRevert(Netroom.NothingHeld.selector);
        vm.prank(stranger);
        netroom.claimHeld(stranger);
        vm.expectRevert(Netroom.NothingHeld.selector);
        vm.prank(firms[1]);
        netroom.claimHeld(firms[1]);

        vm.prank(stranger);
        netroom.claimHeld(firms[i]);
        assertEq(_balance(firms[i]), expected);
        assertEq(_balance(address(netroom)), 0);

        vm.expectRevert(Netroom.NothingHeld.selector);
        vm.prank(firms[i]);
        netroom.claimHeld(firms[i]);
    }

    function _assertSettledBalance(uint64[][] memory m, uint256 i) internal {
        (uint256 toPay, uint256 toReceive) = _net(m, i);
        assertEq(_balance(firms[i]), START_BALANCE + toReceive - toPay);
    }

    function _assertEveryoneHas(uint256 n, uint256 amount) internal {
        for (uint256 i; i < n; ++i) {
            assertEq(_balance(firms[i]), amount);
        }
        assertEq(_balance(address(netroom)), 0);
    }

    function _assertNothingHeld(uint256 n) internal view {
        for (uint256 i; i < n; ++i) {
            assertEq(euint64.unwrap(netroom.heldFor(firms[i])), bytes32(0), "a payout was held");
        }
    }
}

/// A member that uses up FHE compute in the same transaction before it closes the room. If running out
/// counted as "this member cannot be paid", it could push everybody else's payout into `claimHeld`.
contract Burner is ZamaBscConfig {
    Netroom private immutable _netroom;

    constructor(Netroom netroom) {
        _netroom = netroom;
    }

    /// Many separate operations, to reach the limit per transaction: about 596k and 24k HCU each.
    function burnTotal(uint256 large, uint256 small, bytes calldata data)
        external
        returns (bool, bytes memory)
    {
        euint64 a = FHE.asEuint64(3);
        euint64 b = FHE.asEuint64(5);
        for (uint256 i; i < large; ++i) {
            FHE.mul(a, b);
        }
        for (uint256 i; i < small; ++i) {
            FHE.randEuint64();
        }
        return address(_netroom).call(data);
    }

    /// One long chain, to reach the depth limit: each transfer to Netroom hangs its balance off the last.
    function burnDepth(uint256 transfers, bytes calldata data) external returns (bool, bytes memory) {
        IERC7984 token = _netroom.token();
        for (uint256 i; i < transfers; ++i) {
            euint64 zero = FHE.asEuint64(0);
            FHE.allowTransient(zero, address(token));
            token.confidentialTransfer(address(_netroom), zero);
        }
        return address(_netroom).call(data);
    }
}

contract ComputeAttackTest is Base {
    uint256 internal constant N = 5;
    Burner internal burner;

    /// The attacker sits in seat 0, so everybody who can be hurt comes after it.
    function setUp() public override {
        super.setUp();
        burner = new Burner(netroom);
        firms[0] = address(burner);
    }

    function test_burningTheTransactionLimitCannotHoldPayouts() public {
        uint256 id = _fundedRoom(false, N);
        _sweepTotal(abi.encodeCall(Netroom.settle, (id)));
    }

    function test_burningTheTransactionLimitCannotHoldPayoutsInAPublicRoom() public {
        uint256 id = _fundedRoom(true, N);
        _sweepTotal(abi.encodeCall(Netroom.settle, (id)));
    }

    function test_burningTheTransactionLimitCannotHoldRefunds() public {
        uint256 id = _fundedRoom(false, N - 1);
        _sweepTotal(abi.encodeCall(Netroom.unwind, (id)));
    }

    function test_burningTheDepthLimitCannotHoldPayouts() public {
        uint256 id = _fundedRoom(false, N);
        _sweepDepth(abi.encodeCall(Netroom.settle, (id)));
    }

    function test_burningTheDepthLimitCannotHoldRefunds() public {
        uint256 id = _fundedRoom(false, N - 1);
        _sweepDepth(abi.encodeCall(Netroom.unwind, (id)));
    }

    function test_theRoomStillSettlesAfterAnAttack() public {
        uint256 id = _fundedRoom(false, N);
        (bool ok, bytes memory why) = burner.burnTotal(30, 0, abi.encodeCall(Netroom.settle, (id)));
        assertFalse(ok);
        assertEq(why, abi.encodeWithSelector(IHostErrors.HCUTransactionLimitExceeded.selector));

        vm.prank(firms[1]);
        netroom.settle(id);
        uint64[][] memory m = _circle();
        for (uint256 i; i < N; ++i) {
            (uint256 toPay, uint256 toReceive) = _net(m, i);
            assertEq(_balance(firms[i]), START_BALANCE + toReceive - toPay);
        }
    }

    function test_allThreeComputeLimitErrorsStopTheSettle() public {
        uint256 id = _fundedRoom(false, N);
        bytes4[3] memory limits = [
            IHostErrors.HCUTransactionLimitExceeded.selector,
            IHostErrors.HCUTransactionDepthLimitExceeded.selector,
            IHostErrors.HCUBlockLimitExceeded.selector
        ];
        bytes4 transfer = bytes4(keccak256("confidentialTransfer(address,bytes32)"));
        for (uint256 i; i < 3; ++i) {
            // Only the last member's payout runs out, so all the others were sent before it.
            vm.mockCallRevert(
                address(cusdc), abi.encodeWithSelector(transfer, firms[N - 1]), abi.encodePacked(limits[i])
            );
            vm.expectRevert(limits[i]);
            vm.prank(firms[1]);
            netroom.settle(id);
        }
        // Any other refusal holds that one payout.
        vm.mockCallRevert(address(cusdc), abi.encodeWithSelector(transfer, firms[N - 1]), hex"12345678");
        vm.prank(firms[1]);
        netroom.settle(id);
        assertNotEq(euint64.unwrap(netroom.heldFor(firms[N - 1])), bytes32(0));
    }

    function _fundedRoom(bool publishTotals, uint256 funders) internal returns (uint256 id) {
        id = _readyRoom(N, publishTotals);
        _submitAll(id, _circle());
        _fundAll(id, funders);
    }

    /// Leaves between nothing and more than enough compute for the call, in steps of 72k HCU. One payout
    /// costs about 586k, so every payout gets its turn to be the one that runs out.
    function _sweepTotal(bytes memory data) internal {
        uint256 worked;
        uint256 stopped;
        for (uint256 left; left < 66; ++left) {
            uint256 small = 66 - left;
            uint256 snap = vm.snapshotState();
            (bool ok, bytes memory why) = burner.burnTotal(25, small * 3, data);
            if (_outcome(ok, why, IHostErrors.HCUTransactionLimitExceeded.selector)) ++worked;
            else ++stopped;
            vm.revertToState(snap);
        }
        assertGt(worked, 5, "the sweep covers runs that work");
        assertGt(stopped, 25, "and runs that run out");
    }

    function _sweepDepth(bytes memory data) internal {
        uint256 worked;
        uint256 stopped;
        for (uint256 transfers = 8; transfers <= 22; ++transfers) {
            uint256 snap = vm.snapshotState();
            (bool ok, bytes memory why) = burner.burnDepth(transfers, data);
            if (_outcome(ok, why, IHostErrors.HCUTransactionDepthLimitExceeded.selector)) ++worked;
            else ++stopped;
            vm.revertToState(snap);
        }
        assertGt(worked, 2, "the sweep covers runs that work");
        assertGt(stopped, 2, "and runs that run out");
    }

    /// Either it worked and nobody's payout is held, or it stopped with the compute error.
    function _outcome(bool ok, bytes memory why, bytes4 limit) internal view returns (bool) {
        for (uint256 i; i < N; ++i) {
            assertEq(euint64.unwrap(netroom.heldFor(firms[i])), bytes32(0), "a payout was held");
        }
        if (!ok) assertEq(why, abi.encodePacked(limit), "stopped with the compute error");
        return ok;
    }
}

interface IExecutor {
    function getHCULimitAddress() external view returns (address);
    function getCleartextArithmeticAddress() external view returns (address);
}

/// The live cUSDCMock sits behind a proxy, so this one does too. It matters here: every call level keeps back
/// a little gas when the level below it runs out.
contract ProxiedToken is TestConfidentialUSDC {
    constructor(IERC20 usdc) TestConfidentialUSDC(usdc) {}

    function init() external {
        FHE.setCoprocessor(ZamaConfig.getBscCoprocessorConfig());
    }
}

/// Somebody closes the room with a gas limit picked so that only some payouts run out. A payout that runs out
/// of gas must stop the whole call. If it counted as refused, it would end up in `claimHeld`.
/// Measured here: at most about 15k gas is left when a payout runs out, and holding one costs at least 40k.
contract GasLimitTest is Base {
    bytes32 internal constant IMPLEMENTATION_SLOT =
        0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc;
    address internal constant NOTHING = address(0x1111111111111111111111111111111111111111);

    function setUp() public override {
        super.setUp();
        ProxiedToken implementation = new ProxiedToken(IERC20(address(usdc)));
        bytes memory init = abi.encodeCall(ProxiedToken.init, ());
        cusdc = TestConfidentialUSDC(address(new ERC1967Proxy(address(implementation), init)));
        netroom = new Netroom(cusdc);
    }

    function test_noGasLimitTurnsAPayoutIntoAHeldOne() public {
        uint256 id = _fundedRoom(3, 3);
        _sweepGas(3, abi.encodeCall(Netroom.settle, (id)));
    }

    function test_noGasLimitTurnsARefundIntoAHeldOne() public {
        uint256 id = _fundedRoom(4, 3);
        _sweepGas(4, abi.encodeCall(Netroom.unwind, (id)));
    }

    /// The refund that runs out of gas is also the last thing the call does.
    function test_noGasLimitHoldsTheOnlyRefund() public {
        uint256 id = _fundedRoom(3, 1);
        _sweepGas(3, abi.encodeCall(Netroom.unwind, (id)));
    }

    function test_noGasLimitHoldsAnybodyButTheBlockedMember() public {
        uint256 id = _fundedRoom(4, 4);
        cusdc.setBlocked(firms[3], true);
        _sweepGas(3, abi.encodeCall(Netroom.settle, (id)));
    }

    function _fundedRoom(uint256 n, uint256 funders) internal returns (uint256 id) {
        id = _readyRoom(n, false);
        uint64[][] memory m = _matrix(n);
        m[0][1] = 100 * USD;
        m[1][2] = 250 * USD;
        m[2][0] = 40 * USD;
        _submitAll(id, m);
        _fundAll(id, funders);
    }

    /// Finds the least gas that works, then tries some 400 limits around it. Below it nothing may happen at
    /// all, from it upwards everything has to, and in no case may a payout to the first `n` members be held.
    function _sweepGas(uint256 n, bytes memory data) internal {
        vm.warp(block.timestamp + 2 days); // after the deadline anybody may close the room
        _countAllGas();
        uint256 low = 100_000;
        uint256 enough = 16_777_216;
        assertFalse(_worksWith(n, data, low));
        assertTrue(_worksWith(n, data, enough));
        while (enough - low > 200) {
            uint256 mid = (low + enough) / 2;
            if (_worksWith(n, data, mid)) enough = mid;
            else low = mid;
        }
        uint256 step = enough / 600;
        for (uint256 g = low; g > enough / 2; g -= step) {
            assertFalse(_worksWith(n, data, g), "worked with less than enough gas");
        }
        for (uint256 g = enough; g < enough + enough / 8; g += step) {
            assertTrue(_worksWith(n, data, g), "failed with more than enough gas");
        }
    }

    function _worksWith(uint256 n, bytes memory data, uint256 gasLimit) internal returns (bool ok) {
        uint256 snap = vm.snapshotState();
        vm.prank(stranger);
        (ok,) = address(netroom).call{gas: gasLimit}(data);
        for (uint256 i; i < n; ++i) {
            assertEq(euint64.unwrap(netroom.heldFor(firms[i])), bytes32(0), "a payout was held");
        }
        vm.revertToState(snap);
    }

    /// The local FHE stack also keeps every value in the clear, for tests, and switches the gas meter off
    /// while it does. When it runs out of gas in there the meter stays off, and the rest of the call is free.
    /// No chain does that. So this takes out the record keeping and the switching. Amounts cannot be read
    /// afterwards, which this test does not need.
    function _countAllGas() internal {
        address executor = fhevm.protocol().executor;
        address limits = IExecutor(executor).getHCULimitAddress();
        vm.etch(IExecutor(executor).getCleartextArithmeticAddress(), hex"00");
        vm.etch(NOTHING, hex"00");
        _dropCheatcodes(executor);
        _dropCheatcodes(limits);
        _dropCheatcodes(fhevm.protocol().acl);
    }

    /// Points every call to Foundry's cheatcode address at a contract that does nothing.
    function _dropCheatcodes(address proxy) internal {
        address implementation = address(uint160(uint256(vm.load(proxy, IMPLEMENTATION_SLOT))));
        bytes memory code = implementation.code;
        bytes20 from = bytes20(address(vm));
        uint256 found;
        for (uint256 i; i + 20 <= code.length; ++i) {
            uint256 k;
            while (k < 20 && code[i + k] == from[k]) {
                ++k;
            }
            if (k < 20) continue;
            for (k = 0; k < 20; ++k) {
                code[i + k] = bytes20(NOTHING)[k];
            }
            ++found;
        }
        assertGt(found, 0, "the local stack has changed, check this helper");
        vm.etch(implementation, code);
    }
}

interface ITransferListener {
    function onTransfer() external;
}

/// cUSDC gone bad: it calls somebody back before and after every transfer.
contract HookToken is TestConfidentialUSDC {
    ITransferListener private _listener;

    constructor(IERC20 usdc) TestConfidentialUSDC(usdc) {}

    function setListener(ITransferListener listener) external {
        _listener = listener;
    }

    function confidentialTransfer(address to, euint64 amount)
        public
        override(ERC7984, IERC7984)
        returns (euint64 moved)
    {
        _callBack();
        moved = super.confidentialTransfer(to, amount);
        _callBack();
    }

    function confidentialTransferFrom(address from, address to, euint64 amount)
        public
        override(ERC7984, IERC7984)
        returns (euint64 moved)
    {
        _callBack();
        moved = super.confidentialTransferFrom(from, to, amount);
        _callBack();
    }

    function _callBack() private {
        if (address(_listener) != address(0)) _listener.onTransfer();
    }
}

/// A member that calls back into Netroom whenever the token gives it the chance.
contract ReentrantMember is ITransferListener {
    Netroom private immutable _netroom;
    uint256 public attempts;
    uint256 public notStopped;
    bytes[] private _calls;

    constructor(Netroom netroom) {
        _netroom = netroom;
    }

    function aim(bytes[] calldata calls) external {
        for (uint256 i; i < calls.length; ++i) {
            _calls.push(calls[i]);
        }
    }

    function onTransfer() external {
        for (uint256 i; i < _calls.length; ++i) {
            (bool ok, bytes memory why) = address(_netroom).call(_calls[i]);
            ++attempts;
            if (ok || bytes4(why) != ReentrancyGuardTransient.ReentrancyGuardReentrantCall.selector) {
                ++notStopped;
            }
        }
    }
}

contract ReentrancyTest is Base {
    HookToken internal bad;
    ReentrantMember internal mallory;

    /// The same set-up on a separate Netroom whose token is hostile. The attacker sits in seat 4, which is
    /// due money in `_circle`.
    function setUp() public override {
        super.setUp();
        bad = new HookToken(IERC20(address(usdc)));
        cusdc = bad;
        netroom = new Netroom(bad);
        mallory = new ReentrantMember(netroom);
        firms[4] = address(mallory);
    }

    function test_reenteringWhileFundingAndSettlingPaysOnce() public {
        uint64[][] memory m = _circle();
        uint256 id = _armedRoom(m);
        _fundAll(id, 5);
        _settle(id);
        _assertStopped();
        for (uint256 i; i < 5; ++i) {
            (uint256 toPay, uint256 toReceive) = _net(m, i);
            assertEq(_balance(firms[i]), START_BALANCE + toReceive - toPay);
        }
        assertEq(_balance(address(netroom)), 0);
    }

    function test_reenteringWhileRefundsGoOutPaysOnce() public {
        uint64[][] memory m = _circle();
        m[4][0] = 10_000 * USD; // now the attacker pays in, and is refunded
        uint256 id = _armedRoom(m);
        for (uint256 i = 1; i < 5; ++i) {
            _fund(id, i);
        }
        assertLt(_balance(address(mallory)), START_BALANCE);
        vm.prank(firms[1]);
        netroom.unwind(id);
        _assertStopped();
        for (uint256 i; i < 5; ++i) {
            assertEq(_balance(firms[i]), START_BALANCE);
        }
        assertEq(_balance(address(netroom)), 0);
    }

    function test_reenteringWhileClaimingPaysOnce() public {
        uint64[][] memory m = _circle();
        uint256 id = _armedRoom(m);
        uint256 other = _open(5, false);
        _submitAll(other, m);
        _fundAll(id, 5);
        _fundAll(other, 5); // money of another room, there to be stolen
        bad.setBlocked(address(mallory), true);
        _settle(id);
        bad.setBlocked(address(mallory), false);

        (, uint256 due) = _net(m, 4);
        (, uint256 collected) = _totalsOf(m);
        assertEq(_balance(address(netroom)), collected + due);
        uint256 before = mallory.attempts();
        vm.prank(address(mallory));
        netroom.claimHeld(address(mallory));
        assertGt(mallory.attempts(), before);
        _assertStopped();
        assertEq(_balance(address(mallory)), START_BALANCE + due);
        assertEq(_balance(address(netroom)), collected);

        vm.expectRevert(Netroom.NothingHeld.selector);
        vm.prank(address(mallory));
        netroom.claimHeld(address(mallory));
    }

    /// Opens a room, submits the rows, and has the attacker try every function that can move money on every transfer.
    function _armedRoom(uint64[][] memory m) internal returns (uint256 id) {
        id = _readyRoom(5, false);
        _submitAll(id, m);
        bytes[] memory calls = new bytes[](5);
        calls[0] = abi.encodeCall(Netroom.fund, (id, _version(id)));
        calls[1] = abi.encodeCall(Netroom.settle, (id));
        calls[2] = abi.encodeCall(Netroom.unwind, (id));
        calls[3] = abi.encodeCall(Netroom.claimHeld, (address(mallory)));
        calls[4] = abi.encodeCall(Netroom.rerun, (id, type(uint256).max, uint64(block.timestamp + 1 days)));
        mallory.aim(calls);
        bad.setListener(mallory);
    }

    function _assertStopped() internal view {
        assertGt(mallory.attempts(), 0, "the attacker was called back");
        assertEq(mallory.notStopped(), 0, "every call back into Netroom was refused");
    }
}
