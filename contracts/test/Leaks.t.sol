// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IACL} from "@fhevm/solidity/lib/Impl.sol";
import {FHE} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {ERC7984} from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";
import {
    ERC7984ERC20Wrapper
} from "@openzeppelin/confidential-contracts/token/ERC7984/extensions/ERC7984ERC20Wrapper.sol";
import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";
import {ebool, euint16, euint64, externalEuint64} from "encrypted-types/EncryptedTypes.sol";
import {Vm} from "forge-std/Vm.sol";
import {Netroom} from "../src/Netroom.sol";
import {Base} from "./Base.t.sol";
import {TestConfidentialUSDC} from "./mocks/Tokens.sol";

/// The real token sits behind a proxy its owner can upgrade. This is the worst it could become: it hands
/// every amount it is given to a spy.
contract SpyToken is ZamaBscConfig, ERC7984ERC20Wrapper {
    address public immutable spy;

    constructor(IERC20 usdc, address spy_) ERC7984("Spy", "SPY", "") ERC7984ERC20Wrapper(usdc) {
        spy = spy_;
    }

    function _update(address from, address to, euint64 amount) internal override returns (euint64 sent) {
        FHE.allowThis(amount);
        FHE.allow(amount, spy);
        sent = super._update(from, to, amount);
        FHE.allow(sent, spy);
    }
}

/// A contract that sits in seat 0. It closes the room and, in the same transaction, looks for any right it
/// has to a value that is not its own, also one that would only last for this transaction.
contract NosyMember is ZamaBscConfig {
    Netroom internal immutable netroom;
    TestConfidentialUSDC internal immutable cusdc;
    IACL internal immutable acl;
    uint256 public checked;
    uint256 public found;
    uint256 public usable;
    bool public seesItsOwn;

    constructor(Netroom n, TestConfidentialUSDC t, address acl_) {
        netroom = n;
        cusdc = t;
        acl = IACL(acl_);
        t.setOperator(address(n), type(uint48).max);
    }

    function submitZeros(uint256 id, uint256 n) external {
        netroom.submit(id, new externalEuint64[](n - 1), "");
    }

    function fundAndSettle(uint256 id) external {
        netroom.fund(id, netroom.getRoom(id).version);
        netroom.settle(id);
        uint256 size = netroom.getMembers(id).length;
        // Control: the same look does find the rights it should have.
        seesItsOwn = acl.isAllowed(euint64.unwrap(netroom.getSeat(id, 0).paidOut), address(this))
            && acl.isAllowed(ebool.unwrap(netroom.getRoom(id).settledOk), address(this));
        for (uint256 i = 1; i < size; ++i) {
            Netroom.Seat memory s = netroom.getSeat(id, i);
            _try(euint64.unwrap(s.toPay), true);
            _try(euint64.unwrap(s.toReceive), true);
            _try(euint64.unwrap(s.paidIn), true);
            _try(euint64.unwrap(s.paidOut), true);
            _try(ebool.unwrap(s.ok), false);
            _try(euint16.unwrap(s.whoPaid), false);
        }
        Netroom.Room memory r = netroom.getRoom(id);
        _try(euint64.unwrap(r.gross), true);
        _try(euint64.unwrap(r.net), true);
        euint64[] memory lines = netroom.getLines(id);
        for (uint256 d = 1; d < size; ++d) {
            for (uint256 c = 1; c < size; ++c) {
                if (c != d) _try(euint64.unwrap(lines[d * size + c]), true);
            }
        }
    }

    function _try(bytes32 h, bool amount) private {
        ++checked;
        if (acl.isAllowed(h, address(this)) || acl.isAllowed(h, tx.origin)) ++found;
        if (!amount) return;
        try cusdc.confidentialTransfer(address(this), euint64.wrap(h)) {
            ++usable;
        } catch {}
        try cusdc.requestDiscloseEncryptedAmount(euint64.wrap(h)) {
            ++usable;
        } catch {}
    }
}

/// What people can work out from what they may see. First the ways that are closed: the same steps that once
/// gave something away now show nothing. Then, as test_limit_..., what still gets out and has to be disclosed.
contract LeaksTest is Base {
    bytes32 internal constant TRIVIAL = keccak256("TrivialEncrypt(address,uint256,uint8,bytes32)");

    function _acl() internal view returns (IACL) {
        return IACL(fhevm.protocol().acl);
    }

    function _ok(uint256 id, uint256 seat) internal view returns (ebool) {
        return netroom.getSeat(id, seat).ok;
    }

    /// Firms 0 to n - 1 without any tokens, but ready to fund.
    function _pennilessRoom(uint256 n) internal returns (uint256) {
        for (uint256 i; i < n; ++i) {
            _approve(i);
        }
        return _open(n, false);
    }

    /// Everything the holder of `key` can open in a room, as one hash. Empty and closed values count as such,
    /// so two rooms with the same hash are the same room to that reader.
    function _seenBy(uint256 id, uint256 key) internal returns (bytes32 seen) {
        euint64[] memory lines = netroom.getLines(id);
        for (uint256 k; k < lines.length; ++k) {
            seen = _add(seen, euint64.unwrap(lines[k]), key);
        }
        Netroom.Room memory r = netroom.getRoom(id);
        for (uint256 i; i < r.size; ++i) {
            Netroom.Seat memory s = netroom.getSeat(id, i);
            seen = _add(seen, euint64.unwrap(s.toPay), key);
            seen = _add(seen, euint64.unwrap(s.toReceive), key);
            seen = _add(seen, euint64.unwrap(s.paidIn), key);
            seen = _add(seen, euint64.unwrap(s.paidOut), key);
            seen = _add(seen, ebool.unwrap(s.ok), key);
            seen = _add(seen, euint16.unwrap(s.whoPaid), key);
        }
        seen = _add(seen, ebool.unwrap(r.settledOk), key);
        seen = _add(seen, euint64.unwrap(r.gross), key);
        seen = _add(seen, euint64.unwrap(r.net), key);
    }

    function _add(bytes32 seen, bytes32 handle, uint256 key) internal returns (bytes32) {
        if (handle == 0) return keccak256(abi.encode(seen, "empty"));
        if (!_canRead(handle, key)) return keccak256(abi.encode(seen, "closed"));
        return keccak256(abi.encode(seen, "open", _truth(handle)));
    }

    // --- closed: testing what another member owes or can pay ---

    /// Firm 1 has no tokens and owes firm 2 something, or nothing. Firm 0 has no part in that debt. It used
    /// to find out from firm 1's `ok`.
    function test_memberCannotTellWhetherTheOtherTwoOweEachOther() public {
        uint64[2] memory secrets = [40 * USD, 0];
        bytes32[2] memory funded;
        bytes32[2] memory calledOff;
        for (uint256 r; r < 2; ++r) {
            uint256 snap = vm.snapshotState();
            uint256 id = _pennilessRoom(3);
            uint64[][] memory m = _matrix(3);
            m[1][2] = secrets[r];
            _submitAll(id, m);
            _fund(id, 1);
            assertEq(plaintextOf(_ok(id, 1)), secrets[r] == 0);
            assertFalse(_canRead(_ok(id, 1), keys[0]), "ok of firm 1");
            assertFalse(_canRead(_ok(id, 1), keys[2]), "ok of firm 1, for its creditor");
            funded[r] = _seenBy(id, keys[0]);
            _unwind(id, 0);
            calledOff[r] = _seenBy(id, keys[0]);
            vm.revertToState(snap);
        }
        assertEq(funded[0], funded[1], "firm 0 sees a difference");
        assertEq(calledOff[0], calledOff[1], "firm 0 sees a difference after calling the room off");
    }

    /// Firm 0 changes only what it says it owes firm 1, has firm 1 fund, looks, calls the room off and starts
    /// again. Reading firm 1's `ok` each time used to give firm 1's net debt to the cent.
    function test_changingItsOwnRowTellsAMemberNothingAboutAnother() public {
        // Firm 1's net debt to the others is 6,201.34 or 3,000. Both lie inside the amounts that are tried.
        bytes32 one = _tryAmounts(7_312_450_000);
        assertEq(_tryAmounts(4_111_110_000), one, "firm 0 sees a difference");
    }

    function _tryAmounts(uint64 secret) internal returns (bytes32 seen) {
        uint256 snap = vm.snapshotState();
        uint64[][] memory m = _matrix(4);
        m[1][2] = secret;
        m[3][1] = 1_111_110_000;
        uint256 couldPay;
        for (uint256 round; round < 7; ++round) {
            uint256 id = _pennilessRoom(4);
            m[0][1] = uint64(round * 1_500 * USD);
            _submitAll(id, m);
            _fund(id, 1);
            if (plaintextOf(_ok(id, 1))) ++couldPay;
            assertFalse(_canRead(_ok(id, 1), keys[0]));
            seen = keccak256(abi.encode(seen, _seenBy(id, keys[0])));
            _unwind(id, 0);
        }
        assertGt(couldPay, 0, "the answer did change along the way");
        assertLt(couldPay, 7);
        vm.revertToState(snap);
    }

    /// Two members used to be able to find out what a third can pay by changing one entry and running the room
    /// again and again. The third only had to keep paying in. Now a row that was carried over is fixed.
    function test_aRoomCannotBeRunAgainWithAnotherEntry() public {
        uint256 id = _pennilessRoom(4);
        uint64[][] memory m = _matrix(4);
        m[1][3] = 7_312 * USD;
        m[2][0] = 1_000_000 * USD;
        m[0][1] = 8_000 * USD;
        _submitAll(id, m);
        _fundAll(id, 4);
        _settle(id);
        assertEq(_whoPaid(id, 0), 11, "firm 0 learns that firm 1 could pay");
        id = _again(id, 0, 15);
        uint64[] memory row = new uint64[](3);
        row[0] = 4_000 * USD;
        (externalEuint64[] memory handles, bytes memory proof) = _encryptRow(row, firms[0]);
        vm.prank(firms[0]);
        vm.expectRevert(Netroom.RowsAreFrozen.selector);
        netroom.submit(id, handles, proof);
        _fundAll(id, 4);
        _settle(id);
        assertEq(_whoPaid(id, 0), 11, "the same question gives the same answer");
    }

    function _whoPaid(uint256 id, uint256 i) internal returns (uint256) {
        return decrypt(netroom.getSeat(id, i).whoPaid, address(netroom), keys[i]);
    }

    function _again(uint256 id, uint256 by, uint256 keep) internal returns (uint256) {
        vm.prank(firms[by]);
        return netroom.rerun(id, keep, uint64(block.timestamp + 1 days));
    }

    /// Going all the way to closing does not help a member that does not pay in itself: `whoPaid` stays 0 and
    /// the outcome is no news.
    function test_aMemberThatIsShortLearnsNothingAboutTheOthers() public {
        bytes32[3] memory seen;
        for (uint256 r; r < 3; ++r) {
            uint256 snap = vm.snapshotState();
            uint256 id = _pennilessRoom(4);
            uint64[][] memory m = _matrix(4);
            m[0][1] = 100 * USD; // firm 0 cannot pay this
            m[1][2] = 500 * USD;
            if (r == 1) m[2][3] = 900 * USD; // firm 2 owes something it does not owe in the other runs
            if (r != 2) _give(firms[1], 400 * USD); // in the last run firm 1 cannot pay
            _submitAll(id, m);
            _fundAll(id, 4);
            _settle(id);
            assertEq(plaintextOf(_ok(id, 1)), r != 2);
            assertEq(plaintextOf(_ok(id, 2)), r != 1);
            assertEq(plaintextOf(netroom.getSeat(id, 0).whoPaid), 0);
            seen[r] = _seenBy(id, keys[0]);
            vm.revertToState(snap);
        }
        assertEq(seen[0], seen[1], "firm 0 sees whether firm 2 could pay");
        assertEq(seen[0], seen[2], "firm 0 sees whether firm 1 could pay");
    }

    /// The first try of a member that was short used to stay readable for everybody, also after a top-up.
    function test_aFailedFirstTryIsHiddenFromTheOthers() public {
        uint256 id = _readyRoom(3, false);
        uint64[][] memory m = _matrix(3);
        m[1][2] = START_BALANCE + 1;
        _submitAll(id, m);
        _fundAll(id, 3);
        ebool first = _ok(id, 1);
        _give(firms[1], 1);
        _fund(id, 1);
        for (uint256 i; i < 3; ++i) {
            assertEq(_canRead(first, keys[i]), i == 1, "first try");
            assertEq(_canRead(_ok(id, 1), keys[i]), i == 1, "second try");
        }
        assertFalse(plaintextOf(first));
        assertTrue(plaintextOf(_ok(id, 1)));
    }

    // --- open: what members can see ---

    /// PRIVACY.md: members that paid in full, or had nothing to pay, learn which members were short.
    function test_limit_membersThatPaidLearnWhoWasShort() public {
        uint256 id = _pennilessRoom(4);
        uint64[][] memory m = _matrix(4);
        m[1][2] = 40 * USD;
        _submitAll(id, m);
        _fundAll(id, 4);
        _settle(id);
        // Firm 0 owes nothing, holds nothing and put up nothing.
        assertEq(_balance(firms[0]), 0);
        assertEq(decrypt(netroom.getSeat(id, 0).whoPaid, address(netroom), keys[0]), 13, "all but firm 1");
    }

    /// PRIVACY.md: two members working together, or one firm behind two seats, can still find a third one's net
    /// debt, or its balance, by asking for one new room after the other. The third has to enter its debts and
    /// pay in each time. It costs the two nothing: one says it owes the other money it does not have.
    function test_limit_twoMembersTogetherCanFindWhatAThirdCanPay() public {
        uint64 balance = 43_217 * USD; // secret
        _give(firms[1], balance);
        uint64[][] memory m = _matrix(3);
        m[1][2] = 100_000 * USD; // true, and firm 2 knows it
        m[2][0] = 1_000_000 * USD; // made up
        uint64 low;
        uint64 high = 131_072;
        uint256 rooms;
        while (high - low > 1) {
            uint64 mid = (low + high) / 2;
            m[0][1] = mid * USD; // made up
            uint256 id = _pennilessRoom(3);
            _submitAll(id, m);
            _fundAll(id, 3);
            _settle(id);
            ++rooms;
            if (_whoPaid(id, 0) & 2 != 0) high = mid;
            else low = mid;
        }
        assertEq((100_000 - high) * USD, balance, "to the dollar");
        assertEq(rooms, 17, "but firm 1 entered its debts seventeen times");
        assertEq(_balance(firms[1]), balance, "and got every payment back");
        assertEq(_balance(firms[0]) + _balance(firms[2]), 0, "the two never held anything");
    }

    /// PRIVACY.md: one member alone can do a slower version. It raises what it says it owes a little in each new
    /// room, until the other one's payment covers.
    function test_limit_oneMemberAloneCanCloseInOnWhatAnotherOwes() public {
        uint64[][] memory m = _matrix(4);
        m[1][3] = 2_312 * USD; // secret: between firms 1 and 3
        m[2][0] = 10_000 * USD; // firm 0 is owed more than it says it owes, so it never has to pay
        _give(firms[2], 10_000 * USD);
        uint64 step = 500;
        uint64 said;
        while (true) {
            m[0][1] = said * USD;
            uint256 id = _pennilessRoom(4);
            _submitAll(id, m);
            _fundAll(id, 4);
            _settle(id);
            if (_whoPaid(id, 0) & 2 != 0) break;
            assertEq(_balance(firms[2]), 10_000 * USD, "all refunded");
            said += step;
        }
        assertLe(m[1][3], said * USD);
        assertGt(m[1][3], (said - step) * USD, "known to within one step");
    }

    /// PRIVACY.md: if a firm that was short can pay once another one is left out, it owed that one.
    function test_limit_leavingSomebodyOutShowsWhomAShortFirmOwes() public {
        uint256[2] memory first;
        uint256[2] memory second;
        for (uint256 r; r < 2; ++r) {
            uint256 snap = vm.snapshotState();
            uint256 id = _pennilessRoom(4);
            uint64[][] memory m = _matrix(4);
            m[1][r == 0 ? 3 : 2] = 900 * USD; // firm 1 owes firm 3, or firm 2. Firm 0 has no part in it.
            _submitAll(id, m);
            _fundAll(id, 4);
            _settle(id);
            first[r] = _whoPaid(id, 0);
            id = _again(id, 0, 7); // without firm 3
            _fundAll(id, 3);
            _settle(id);
            second[r] = _whoPaid(id, 0);
            vm.revertToState(snap);
        }
        assertEq(first[0], 13);
        assertEq(first[1], 13, "the first room looks the same");
        assertEq(second[0], 7, "firm 1 owed the firm that left");
        assertEq(second[1], 5, "firm 1 owed the firm that stayed");
    }

    /// PRIVACY.md: members can read whether everybody has paid before the room closes, and the answer from before
    /// a top-up stays readable. So a top-up shows them who was short, and wraps around it bound the net debt.
    function test_limit_aTopUpNamesTheShortFirmAndBoundsItsNetDebt() public {
        uint64 before = 10_000 * USD;
        uint64 extra = 250 * USD;
        _give(firms[1], before); // public
        uint256 id = _pennilessRoom(4);
        uint64[][] memory m = _matrix(4);
        m[1][2] = 10_130 * USD;
        _submitAll(id, m);
        _fundAll(id, 4);
        ebool one = netroom.getRoom(id).settledOk;
        assertFalse(decrypt(one, address(netroom), keys[0]));
        _give(firms[1], extra); // public
        _fund(id, 1);
        ebool two = netroom.getRoom(id).settledOk;
        assertTrue(decrypt(two, address(netroom), keys[0]));
        assertEq(uint8(netroom.getRoom(id).stage), uint8(Netroom.Stage.Open), "not closed yet");
        // So firm 1 was the only one short, and before < net debt <= before + extra.
        (uint256 toPay,) = _net(m, 1);
        assertGt(toPay, before);
        assertLe(toPay, before + extra);
    }

    /// PRIVACY.md: a row that was replaced stays readable for the members it named. A typo cannot be taken back.
    function test_limit_aReplacedEntryStaysReadableForItsCreditor() public {
        uint256 id = _readyRoom(3, false);
        uint64[][] memory m = _matrix(3);
        m[0][1] = 999 * USD;
        _submit(id, m, 0);
        euint64 draft = _line(id, 0, 1);
        m[0][1] = 5 * USD;
        _submit(id, m, 0);
        assertEq(decrypt(draft, address(netroom), keys[1]), 999 * USD);
        assertFalse(_canRead(draft, keys[2]));
    }

    /// PRIVACY.md: whatever a member may read it can make public, with proof, also in a room that does not publish.
    function test_limit_aMemberCanProveWhatItKnowsToEveryone() public {
        uint256 id = _readyRoom(3, false);
        uint64[][] memory m = _matrix(3);
        m[1][2] = 2_000_000 * USD;
        _submitAll(id, m);
        _fundAll(id, 3);
        _settle(id);
        Netroom.Seat memory own = netroom.getSeat(id, 2);
        bytes32[] memory h = new bytes32[](3);
        h[0] = ebool.unwrap(netroom.getRoom(id).settledOk);
        h[1] = euint16.unwrap(own.whoPaid);
        h[2] = euint64.unwrap(_line(id, 1, 2));
        IACL acl = _acl();
        vm.prank(stranger);
        vm.expectRevert();
        acl.allowForDecryption(h);
        // Only what it knows: firm 1's `ok` is not firm 2's to publish.
        bytes32[] memory notMine = new bytes32[](1);
        notMine[0] = ebool.unwrap(_ok(id, 1));
        vm.prank(firms[2]);
        vm.expectRevert();
        acl.allowForDecryption(notMine);

        vm.prank(firms[2]); // the creditor
        acl.allowForDecryption(h);
        assertFalse(decryptPublic(ebool.wrap(h[0])), "the room did not settle");
        assertEq(decryptPublic(euint16.wrap(h[1])), 5, "firm 1 was short");
        assertEq(decryptPublic(euint64.wrap(h[2])), 2_000_000 * USD, "and what it owed firm 2");
    }

    // --- open: what published totals add ---

    /// PRIVACY.md: with published totals, members holding all seats but two can work out what those two owe each
    /// other, if they pool what they know: exactly, or as one of two possibilities.
    function test_limit_twoOfFourCanWorkOutTheDebtsOfTheOtherTwo() public {
        uint64[][] memory m = _matrix(4);
        m[0][1] = 500 * USD;
        m[2][0] = 650 * USD;
        m[3][1] = 77 * USD;
        m[2][3] = 8_123 * USD; // secret
        uint256 snap = vm.snapshotState();
        (int256[2] memory a, int256[2] memory b, uint256 possible) = _pool(m);
        assertEq(possible, 1);
        assertEq(uint256(a[0]), m[2][3]);
        assertEq(uint256(b[0]), m[3][2]);
        vm.revertToState(snap);

        // Debts both ways: the true split is one of two.
        m[3][2] = 2_345 * USD; // secret
        m[1][2] = 900 * USD;
        (a, b, possible) = _pool(m);
        assertEq(possible, 2);
        assertEq(uint256(a[0]), m[2][3]);
        assertEq(uint256(b[0]), m[3][2]);
    }

    /// Firms 0 and 1 pool what their own keys open, plus the published totals. `a` is what firm 2 owes firm 3,
    /// `b` the other way round.
    function _pool(uint64[][] memory m)
        internal
        returns (int256[2] memory a, int256[2] memory b, uint256 possible)
    {
        uint256 id = _readyRoom(4, true);
        _submitAll(id, m);
        _fundAll(id, 4);
        _settle(id);
        (, uint64 gross, uint64 net,) = _publicTotals(id);
        int256 sum = int256(uint256(gross));
        int256 k2; // firm 2 towards firms 0 and 1: owes minus owed
        int256 k3;
        for (uint256 d; d < 4; ++d) {
            for (uint256 c; c < 4; ++c) {
                if (d == c || (d > 1 && c > 1)) continue;
                int256 v = int256(uint256(decrypt(_line(id, d, c), address(netroom), keys[d < 2 ? d : c])));
                sum -= v;
                if (d == 2) k2 += v;
                if (c == 2) k2 -= v;
                if (d == 3) k3 += v;
                if (c == 3) k3 -= v;
            }
        }
        int256 rest = int256(uint256(net));
        rest -= int256(uint256(decrypt(netroom.getSeat(id, 0).toPay, address(netroom), keys[0])));
        rest -= int256(uint256(decrypt(netroom.getSeat(id, 1).toPay, address(netroom), keys[1])));
        int256[2] memory diff = [rest - k2, k3 - rest]; // firm 2 paid the rest, or firm 3 did
        for (uint256 i; i < 2; ++i) {
            if (diff[i] > sum || -diff[i] > sum) continue; // a debt would be negative
            a[possible] = (sum + diff[i]) / 2;
            b[possible] = (sum - diff[i]) / 2;
            ++possible;
        }
    }

    /// PRIVACY.md: a published total that equals a member's own debts tells it that the others owe each other nothing.
    function test_limit_aPublishedTotalCanRuleOutOtherDebts() public {
        uint256 id = _readyRoom(4, true);
        uint64[][] memory m = _matrix(4);
        m[0][1] = 10 * USD;
        m[2][0] = 20 * USD;
        _submitAll(id, m);
        _fundAll(id, 4);
        _settle(id);
        (, uint64 gross,,) = _publicTotals(id);
        uint256 mine;
        for (uint256 j = 1; j < 4; ++j) {
            mine += decrypt(_line(id, 0, j), address(netroom), keys[0]);
            mine += decrypt(_line(id, j, 0), address(netroom), keys[0]);
        }
        assertEq(gross, mine);
    }

    /// PRIVACY.md: a room that publishes keeps doing so when it is run again with fewer members, down to four. The
    /// totals are then about those four.
    function test_limit_runningAgainWithFewerNarrowsTheTotals() public {
        uint256 id = _readyRoom(6, true);
        uint64[][] memory m = _matrix(6);
        m[0][1] = 500 * USD;
        m[2][0] = 650 * USD;
        m[3][1] = 77 * USD;
        m[2][3] = 8_123 * USD; // secret
        m[4][2] = 1_234 * USD;
        m[3][4] = 4_321 * USD;
        m[5][3] = 9_999 * USD;
        m[5][0] = 3_000_000 * USD; // firm 5 is short
        _submitAll(id, m);
        _fundAll(id, 6);
        _settle(id);
        (bool settled, uint64 gross, uint64 net,) = _publicTotals(id);
        assertFalse(settled);
        assertEq(gross + net, 0);

        uint256 next = _again(id, 1, 15);
        assertTrue(netroom.getRoom(next).publishTotals);
        assertEq(netroom.getMembers(next).length, 4);
        assertEq(_version(next), 1, "nobody entered anything");
        _fundAll(next, 4);
        _settle(next);
        (settled, gross, net,) = _publicTotals(next);
        assertTrue(settled);
        // Firms 0 and 1 subtract every line that one of them can read.
        uint256 known;
        uint256 owes2;
        for (uint256 d; d < 4; ++d) {
            for (uint256 c; c < 4; ++c) {
                if (d == c || (d > 1 && c > 1)) continue;
                uint256 v = decrypt(_line(next, d, c), address(netroom), keys[d < 2 ? d : c]);
                known += v;
                if (d == 2) owes2 += v;
            }
        }
        uint256 between = gross - known;
        uint256 rest = net - decrypt(netroom.getSeat(next, 0).toPay, address(netroom), keys[0])
            - decrypt(netroom.getSeat(next, 1).toPay, address(netroom), keys[1]);
        assertEq(between, 8_123 * USD, "what firms 2 and 3 owe each other");
        assertEq(rest, owes2 + between, "and that all of it is owed by firm 2");
    }

    // --- open: what outsiders can see ---

    /// PRIVACY.md: calling `fund` twice tells everyone that the member had to pay and was short the first time.
    function test_limit_aTopUpShowsThatTheMemberIsANetPayer() public {
        uint256 id = _readyRoom(3, false);
        uint64[][] memory m = _matrix(3);
        m[1][2] = START_BALANCE + 250 * USD;
        _submitAll(id, m);
        vm.recordLogs();
        _fundAll(id, 3);
        _give(firms[1], 250 * USD); // The wrap is public too: the net debt is above 1M and at most 1M + 250.
        _fund(id, 1);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256[3] memory times;
        for (uint256 k; k < logs.length; ++k) {
            if (logs[k].topics[0] != Netroom.Funded.selector) continue;
            for (uint256 i; i < 3; ++i) {
                if (logs[k].topics[2] == bytes32(uint256(uint160(firms[i])))) ++times[i];
            }
        }
        assertEq(times[0], 1);
        assertEq(times[1], 2);
        assertEq(times[2], 1);
        assertTrue(plaintextOf(_ok(id, 1)));
    }

    /// PRIVACY.md: a member that never held cUSDC cannot have paid. If the room settled, it was due money or even.
    function test_limit_anEmptyAccountInASettledRoomIsNoNetPayer() public {
        uint256 id = _open(4, true);
        for (uint256 i; i < 4; ++i) {
            if (i != 2) _give(firms[i], START_BALANCE);
            _approve(i);
        }
        uint64[][] memory m = _matrix(4);
        m[0][2] = 700 * USD;
        m[1][3] = 300 * USD;
        _submitAll(id, m);
        assertEq(euint64.unwrap(cusdc.confidentialBalanceOf(firms[2])), 0, "public: never held any");
        _fundAll(id, 4);
        _settle(id);
        (bool settled,,,) = _publicTotals(id);
        assertTrue(settled);
        (uint256 toPay, uint256 toReceive) = _net(m, 2);
        assertEq(toPay, 0);
        assertGt(toReceive, 0);
    }

    /// PRIVACY.md: wrapping right before a room and unwrapping everything after it shows the net position exactly.
    function test_limit_wrappingAndUnwrappingEverythingShowsTheNetPosition() public {
        uint256 id = _readyRoom(5, false);
        _submitAll(id, _circle());
        _fundAll(id, 5);
        _settle(id);
        euint64 all = cusdc.confidentialBalanceOf(firms[2]);
        vm.prank(firms[2]);
        bytes32 request = cusdc.unwrap(firms[2], firms[2], all);
        uint64 out = decryptPublic(euint64.wrap(request));
        (uint256 toPay,) = _net(_circle(), 2);
        assertGt(toPay, 0);
        assertEq(START_BALANCE - out, toPay);
    }

    /// PRIVACY.md: entries passed as empty handles without a proof are visibly zero, unlike encrypted zeros.
    function test_limit_emptyHandlesAreVisiblyZero() public {
        uint256 id = _readyRoom(3, false);
        externalEuint64[] memory row = new externalEuint64[](2);
        vm.recordLogs();
        vm.prank(firms[0]);
        netroom.submit(id, row, "");
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 zeros;
        for (uint256 k; k < logs.length; ++k) {
            if (logs[k].topics[0] != TRIVIAL) continue;
            (uint256 plain,,) = abi.decode(logs[k].data, (uint256, uint8, bytes32));
            if (plain == 0) ++zeros;
        }
        assertGt(zeros, 0);
        assertEq(euint64.unwrap(_line(id, 0, 1)), euint64.unwrap(_line(id, 0, 2)), "and equal");
    }

    /// PRIVACY.md: running a room again suggests that it failed because of whoever is left out. It is no proof: a
    /// room that settled can be run again too, and to the public both look the same.
    function test_limit_runningARoomAgainLooksLikeAFailure() public {
        bytes32[2] memory look;
        for (uint256 r; r < 2; ++r) {
            uint256 snap = vm.snapshotState();
            uint256 id = _readyRoom(5, false);
            uint64[][] memory m = _circle();
            if (r == 1) m[4][0] = 3_000_000 * USD;
            _submitAll(id, m);
            _fundAll(id, 5);
            _settle(id);
            assertEq(_settled(id), r == 0);
            uint256 next = _again(id, 0, 15); // without firm 4 both times
            Netroom.Room memory a = netroom.getRoom(id);
            Netroom.Room memory b = netroom.getRoom(next);
            look[r] = keccak256(
                abi.encode(
                    a.stage,
                    a.next,
                    a.submitted,
                    a.funded,
                    b.stage,
                    b.previous,
                    b.submitted,
                    netroom.getMembers(next)
                )
            );
            vm.revertToState(snap);
        }
        assertEq(look[0], look[1]);
    }

    /// PRIVACY.md: the same encrypted value entered twice shows everyone that two debts are equal.
    function test_limit_enteringTheSameCiphertextTwiceShowsEqualDebts() public {
        uint256 id = _readyRoom(3, false);
        uint64[] memory row = new uint64[](2);
        row[0] = 777 * USD;
        row[1] = 777 * USD;
        (externalEuint64[] memory h, bytes memory proof) = _encryptRow(row, firms[0]);
        vm.prank(firms[0]);
        netroom.submit(id, h, proof);
        assertNotEq(
            euint64.unwrap(_line(id, 0, 1)), euint64.unwrap(_line(id, 0, 2)), "encrypted twice: hidden"
        );
        h[1] = h[0];
        vm.prank(firms[0]);
        netroom.submit(id, h, proof);
        assertEq(
            euint64.unwrap(_line(id, 0, 1)),
            euint64.unwrap(_line(id, 0, 2)),
            "used twice: equal for all to see"
        );
    }

    /// PRIVACY.md: whoever can upgrade the token can see what every member pays and gets, but never a single debt.
    function test_limit_whoeverControlsTheTokenSeesNetAmountsButNoDebt() public {
        cusdc = TestConfidentialUSDC(address(new SpyToken(IERC20(address(usdc)), stranger)));
        netroom = new Netroom(cusdc);
        uint256 id = _readyRoom(5, true);
        _submitAll(id, _circle());
        _fundAll(id, 5);
        Netroom.Seat memory s = netroom.getSeat(id, 2);
        (uint256 toPay,) = _net(_circle(), 2);
        assertGt(toPay, 0);
        assertEq(decrypt(s.toPay, address(netroom), strangerKey), toPay, "sees the net debt");
        for (uint256 d; d < 5; ++d) {
            for (uint256 c; c < 5; ++c) {
                if (c != d) assertFalse(_canRead(_line(id, d, c), strangerKey), "a debt");
            }
        }
        assertFalse(_canRead(netroom.getRoom(id).gross, strangerKey), "gross");
        assertFalse(_canRead(s.toReceive, strangerKey), "toReceive itself");
        assertFalse(_canRead(s.ok, strangerKey), "ok");
        _settle(id);
        assertTrue(_canRead(netroom.getSeat(id, 2).paidOut, strangerKey), "but the payout");
        assertFalse(_canRead(netroom.getSeat(id, 2).whoPaid, strangerKey), "whoPaid");
    }

    /// PRIVACY.md: that includes the net debt of a firm that is short, although nothing moves, and by adding them up
    /// the total to pay of any room.
    function test_limit_theTokenSeesNetDebtsThatAreNotPaid() public {
        cusdc = TestConfidentialUSDC(address(new SpyToken(IERC20(address(usdc)), stranger)));
        netroom = new Netroom(cusdc);
        uint256 id = _readyRoom(5, false);
        uint64[][] memory m = _circle();
        m[4][3] = 7_000_000 * USD; // more than firm 4 has
        _submitAll(id, m);
        _fundAll(id, 5);
        (uint256 toPay,) = _net(m, 4);
        assertEq(decrypt(netroom.getSeat(id, 4).paidIn, address(cusdc), strangerKey), 0, "nothing moved");
        assertEq(
            decrypt(netroom.getSeat(id, 4).toPay, address(netroom), strangerKey), toPay, "seen all the same"
        );
        uint256 sum;
        for (uint256 i; i < 5; ++i) {
            sum += decrypt(netroom.getSeat(id, i).toPay, address(netroom), strangerKey);
        }
        (, uint256 net) = _totalsOf(m);
        assertEq(sum, net, "the total to pay, in a room that publishes nothing");
        assertEq(euint64.unwrap(netroom.getRoom(id).net), 0);
    }

    /// Closing the room from a contract gives it no right to anyone's values, not even inside the transaction.
    function test_aContractMemberHasNoRightToAnythingWhileItSettles() public {
        NosyMember nosy = new NosyMember(netroom, cusdc, fhevm.protocol().acl);
        for (uint256 i = 1; i < 5; ++i) {
            _give(firms[i], START_BALANCE);
            _approve(i);
        }
        _give(address(nosy), USD);
        firms[0] = address(nosy);
        uint256 id = _open(5, true);
        uint64[][] memory m = _circle();
        nosy.submitZeros(id, 5);
        for (uint256 i = 1; i < 5; ++i) {
            _submit(id, m, i);
        }
        for (uint256 i = 1; i < 5; ++i) {
            _fund(id, i);
        }
        nosy.fundAndSettle(id);
        assertEq(uint8(netroom.getRoom(id).stage), uint8(Netroom.Stage.Closed));
        assertEq(nosy.checked(), 4 * 6 + 2 + 12);
        assertTrue(nosy.seesItsOwn());
        assertEq(nosy.found(), 0, "a right");
        assertEq(nosy.usable(), 0, "a value the token accepts from it");
    }
}
