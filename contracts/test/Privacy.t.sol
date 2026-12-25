// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ICleartextErrors} from "@fhevm/forge/ICleartextErrors.sol";
import {SignedDecryptionPermit, TransportKeypair} from "@fhevm/forge/StdFhevmDecrypt.sol";
import {IACL} from "@fhevm/solidity/lib/Impl.sol";
import {ebool, euint16, euint64, externalEuint64} from "encrypted-types/EncryptedTypes.sol";
import {Vm} from "forge-std/Vm.sol";
import {Netroom} from "../src/Netroom.sol";
import {Base} from "./Base.t.sol";

/// Who can read what, and what an outsider can work out from the chain. Every "can read" here is a real
/// decryption request signed with the reader's key, not a look at the plaintext.
contract PrivacyTest is Base {
    uint256 internal constant FIVE = 5;
    /// The five members, as a set of readers. Bit i is member i.
    uint256 internal constant ALL_MEMBERS = 31;
    uint256 internal constant NOBODY = 0;

    bytes32 internal constant VERIFY_INPUT =
        keccak256("VerifyInput(address,bytes32,address,bytes,uint8,bytes32)");
    bytes32 internal constant ALLOWED = keccak256("Allowed(address,address,bytes32)");
    bytes32 internal constant ALLOWED_FOR_DECRYPTION = keccak256("AllowedForDecryption(address,bytes32[])");

    address internal deployer;
    address internal auditor;
    uint256 internal auditorKey;
    IACL internal acl;

    /// Readers 0 to 4 are the members, then a stranger, then whoever deployed Netroom.
    uint256[] internal readerKeys;
    string[] internal readerNames;

    /// For each handle, the members that may be given it. Filled by the grant test.
    mapping(bytes32 handle => uint256 readers) internal mayRead;

    function setUp() public override {
        super.setUp();
        uint256 deployerKey;
        (deployer, deployerKey) = makeAddrAndKey("deployer");
        vm.prank(deployer);
        netroom = new Netroom(cusdc);
        (auditor, auditorKey) = makeAddrAndKey("auditor");
        acl = IACL(getFhevmCoprocessorConfigOf(address(netroom)).acl);
        for (uint256 i; i < FIVE; ++i) {
            readerKeys.push(keys[i]);
            readerNames.push(string.concat("member ", vm.toString(i)));
        }
        readerKeys.push(strangerKey);
        readerNames.push("stranger");
        readerKeys.push(deployerKey);
        readerNames.push("deployer");
    }

    // --- reading with a key ---

    function readWithPermit(
        bytes32 handle,
        address via,
        TransportKeypair memory keypair,
        SignedDecryptionPermit memory permit
    ) external returns (uint256) {
        bytes32[] memory h = new bytes32[](1);
        h[0] = handle;
        return abi.decode(decrypt(h, via, keypair, permit).abiEncoded(), (uint256));
    }

    function readAsPublic(bytes32 handle) external returns (uint256) {
        bytes32[] memory h = new bytes32[](1);
        h[0] = handle;
        return abi.decode(decryptPublic(h).abiEncoded(), (uint256));
    }

    function canAnyoneRead(bytes32 handle) internal returns (bool) {
        bool flagged = acl.isAllowedForDecryption(handle);
        try this.readAsPublic(handle) returns (uint256 value) {
            assertEq(value, _truth(handle), "decrypted to a wrong value");
            assertTrue(flagged);
            return true;
        } catch (bytes memory reason) {
            assertEq(
                bytes4(reason), ICleartextErrors.CleartextErrorHandleNotAllowedForPublicDecryption.selector
            );
            assertFalse(flagged);
            return false;
        }
    }

    /// Checks `handle` against all seven readers. `readers` has bit r set for each one that may read it.
    function _assertReaders(string memory what, bytes32 handle, uint256 readers) internal {
        assertTrue(handle != 0, string.concat(what, " is empty"));
        for (uint256 r; r < readerKeys.length; ++r) {
            assertEq(
                _canRead(handle, readerKeys[r]),
                readers & (1 << r) != 0,
                string.concat(what, " read by ", readerNames[r])
            );
        }
    }

    // --- rooms ---

    /// Twenty debts between five firms, all different and none a round number.
    function _odd() internal pure returns (uint64[][] memory m) {
        m = _matrix(FIVE);
        for (uint256 i; i < FIVE; ++i) {
            for (uint256 j; j < FIVE; ++j) {
                if (i != j) {
                    m[i][j] = 100_000_007 + uint64(uint256(keccak256(abi.encode(i, j))) % 4_000_000_000);
                }
            }
        }
    }

    function _finishedRoom(bool publishTotals) internal returns (uint256 id) {
        id = _readyRoom(FIVE, publishTotals);
        _submitAll(id, _odd());
        _fundAll(id, FIVE);
        _settle(id);
    }

    /// A room in which the first net payer has no money, so everybody is refunded.
    function _refundedRoom(bool publishTotals) internal returns (uint256 id) {
        (uint256 payer,) = _payerAndReceiver(_odd());
        for (uint256 i; i < FIVE; ++i) {
            _give(firms[i], i == payer ? 1 : START_BALANCE);
            _approve(i);
        }
        id = _open(FIVE, publishTotals);
        _submitAll(id, _odd());
        _fundAll(id, FIVE);
        _settle(id);
        assertFalse(plaintextOf(netroom.getRoom(id).settledOk));
    }

    function _payerAndReceiver(uint64[][] memory m) internal pure returns (uint256 payer, uint256 receiver) {
        (payer, receiver) = (type(uint256).max, type(uint256).max);
        for (uint256 i; i < m.length; ++i) {
            (uint256 toPay, uint256 toReceive) = _net(m, i);
            if (toPay != 0 && payer == type(uint256).max) payer = i;
            if (toReceive != 0 && receiver == type(uint256).max) receiver = i;
        }
        require(payer < m.length && receiver < m.length, "need one of each");
    }

    /// Every encrypted value a finished room shows, with the members that may read it. Values the room never
    /// had must be empty.
    function _table(uint256 id)
        internal
        view
        returns (string[] memory names, bytes32[] memory handles, uint256[] memory readers)
    {
        Netroom.Room memory r = netroom.getRoom(id);
        uint256 count = FIVE * (FIVE - 1) + FIVE * 6 + (r.publishTotals ? 3 : 1);
        names = new string[](count);
        handles = new bytes32[](count);
        readers = new uint256[](count);
        uint256 k;

        // A debt: the firm that owes it and the firm it is owed to.
        euint64[] memory lines = netroom.getLines(id);
        for (uint256 d; d < FIVE; ++d) {
            for (uint256 c; c < FIVE; ++c) {
                if (c == d) continue;
                names[k] = string.concat("line ", vm.toString(d), "->", vm.toString(c));
                handles[k] = euint64.unwrap(lines[d * FIVE + c]);
                readers[k++] = (1 << d) | (1 << c);
            }
        }
        // A seat: that member only, also whether it paid in full and what it learned about the others.
        for (uint256 i; i < FIVE; ++i) {
            Netroom.Seat memory s = netroom.getSeat(id, i);
            string memory seat = string.concat(" of seat ", vm.toString(i));
            (names[k], handles[k], readers[k]) =
            (string.concat("toPay", seat), euint64.unwrap(s.toPay), 1 << i);
            ++k;
            (names[k], handles[k], readers[k]) =
            (string.concat("toReceive", seat), euint64.unwrap(s.toReceive), 1 << i);
            ++k;
            (names[k], handles[k], readers[k]) =
            (string.concat("paidIn", seat), euint64.unwrap(s.paidIn), 1 << i);
            ++k;
            (names[k], handles[k], readers[k]) =
            (string.concat("paidOut", seat), euint64.unwrap(s.paidOut), 1 << i);
            ++k;
            (names[k], handles[k], readers[k]) = (string.concat("ok", seat), ebool.unwrap(s.ok), 1 << i);
            ++k;
            (names[k], handles[k], readers[k]) =
            (string.concat("whoPaid", seat), euint16.unwrap(s.whoPaid), 1 << i);
            ++k;
        }
        // The outcome: all members. The totals: no key at all, not even a member's.
        (names[k], handles[k], readers[k]) = ("settledOk", ebool.unwrap(r.settledOk), ALL_MEMBERS);
        ++k;
        if (r.publishTotals) {
            (names[k], handles[k], readers[k]) = ("gross", euint64.unwrap(r.gross), NOBODY);
            ++k;
            (names[k], handles[k], readers[k]) = ("net", euint64.unwrap(r.net), NOBODY);
            ++k;
        } else {
            assertEq(euint64.unwrap(r.gross), 0, "gross was added up in a private room");
            assertEq(euint64.unwrap(r.net), 0, "net was added up in a private room");
        }
        assertEq(k, count);
    }

    function _checkTable(uint256 id) internal {
        (string[] memory names, bytes32[] memory handles, uint256[] memory readers) = _table(id);
        for (uint256 k; k < handles.length; ++k) {
            _assertReaders(names[k], handles[k], readers[k]);
        }
    }

    // --- who can read ---

    function test_onlyTheRightMembersReadASettledRoom() public {
        uint256 id = _finishedRoom(false);
        assertTrue(plaintextOf(netroom.getRoom(id).settledOk));
        _checkTable(id);
    }

    function test_onlyTheRightMembersReadARefundedRoom() public {
        _checkTable(_refundedRoom(false));
    }

    function test_publishingGivesNoKeyExtraRights() public {
        _checkTable(_finishedRoom(true));
    }

    function test_strangerCannotReadAnyAmount() public {
        // The same stranger, now a full member of another room with the same firms.
        firms[4] = stranger;
        keys[4] = strangerKey;
        uint256 own = _readyRoom(FIVE, false);
        _submitAll(own, _odd());
        _fundAll(own, FIVE);
        _settle(own);
        assertTrue(_canRead(euint64.unwrap(netroom.getSeat(own, 4).toPay), strangerKey));

        (firms[4], keys[4]) = makeAddrAndKey("firm4");
        uint256 other = _finishedRoom(false);
        (, bytes32[] memory handles,) = _table(other);
        for (uint256 k; k < handles.length; ++k) {
            assertFalse(_canRead(handles[k], strangerKey));
        }
    }

    function test_publishingOpensTheThreeTotalsAndNothingElse() public {
        uint256 id = _finishedRoom(true);
        Netroom.Room memory r = netroom.getRoom(id);
        (string[] memory names, bytes32[] memory handles,) = _table(id);
        uint256 open;
        for (uint256 k; k < handles.length; ++k) {
            bool isTotal = handles[k] == ebool.unwrap(r.settledOk) || handles[k] == euint64.unwrap(r.gross)
                || handles[k] == euint64.unwrap(r.net);
            assertEq(canAnyoneRead(handles[k]), isTotal, names[k]);
            if (isTotal) ++open;
        }
        assertEq(open, 3);
    }

    function test_nothingIsPublicWhenTotalsAreNotPublished() public {
        (string[] memory names, bytes32[] memory handles,) = _table(_finishedRoom(false));
        for (uint256 k; k < handles.length; ++k) {
            assertFalse(canAnyoneRead(handles[k]), names[k]);
        }
    }

    function test_refundedRoomPublishesNoAmount() public {
        for (uint256 i; i < FIVE; ++i) {
            _give(firms[i], 1);
            _approve(i);
        }
        uint256 id = _open(FIVE, true);
        _submitAll(id, _odd());
        _fundAll(id, FIVE);
        Netroom.Room memory filled = netroom.getRoom(id);
        assertGt(plaintextOf(filled.gross), 0);
        _settle(id);
        (bool ok, uint64 gross, uint64 net,) = _publicTotals(id);
        assertFalse(ok);
        assertEq(gross, 0);
        assertEq(net, 0);
        // The real sums still exist on chain as ciphertexts. They must stay closed to everyone.
        assertFalse(canAnyoneRead(euint64.unwrap(filled.gross)));
        assertFalse(canAnyoneRead(euint64.unwrap(filled.net)));
        _assertReaders("gross before closing", euint64.unwrap(filled.gross), NOBODY);
        _assertReaders("net before closing", euint64.unwrap(filled.net), NOBODY);
    }

    function test_runningTotalsAreClosedWhileTheRoomFills() public {
        uint256 id = _readyRoom(FIVE, true);
        _submitAll(id, _odd());
        for (uint256 i; i < FIVE; ++i) {
            _fund(id, i);
            Netroom.Room memory r = netroom.getRoom(id);
            _assertReaders("gross so far", euint64.unwrap(r.gross), NOBODY);
            // After the first payment the sum is that member's own net debt, which it may read.
            _assertReaders("net so far", euint64.unwrap(r.net), i == 0 ? 1 : NOBODY);
            assertFalse(canAnyoneRead(euint64.unwrap(r.gross)));
            assertFalse(canAnyoneRead(euint64.unwrap(r.net)));
        }
    }

    function test_heldPayoutIsReadableByItsMemberOnly() public {
        uint64[][] memory m = _odd();
        (, uint256 receiver) = _payerAndReceiver(m);
        uint256 id = _readyRoom(FIVE, false);
        _submitAll(id, m);
        _fundAll(id, FIVE);
        cusdc.setBlocked(firms[receiver], true);
        _settle(id);
        bytes32 held = euint64.unwrap(netroom.heldFor(firms[receiver]));
        _assertReaders("held", held, 1 << receiver);
        assertFalse(canAnyoneRead(held));
    }

    /// The table above only covers handles the contract shows. This goes through every permanent right that
    /// is handed out in a whole run, so a leak through an in-between value would show up as well.
    function test_everyRightGivenInAWholeRunIsOneOfTheTable() public {
        uint256 id = _readyRoom(FIVE, true);
        vm.recordLogs();
        _submitAll(id, _odd());
        for (uint256 i; i < FIVE; ++i) {
            _fund(id, i);
            mayRead[euint64.unwrap(cusdc.confidentialBalanceOf(firms[i]))] |= 1 << i;
        }
        _settle(id);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < FIVE; ++i) {
            mayRead[euint64.unwrap(cusdc.confidentialBalanceOf(firms[i]))] |= 1 << i;
        }
        (, bytes32[] memory handles, uint256[] memory readers) = _table(id);
        for (uint256 k; k < handles.length; ++k) {
            mayRead[handles[k]] |= readers[k];
        }

        uint256 toMembers;
        uint256 toPublic;
        for (uint256 k; k < logs.length; ++k) {
            if (logs[k].emitter != address(acl)) continue;
            if (logs[k].topics[0] == ALLOWED_FOR_DECRYPTION) {
                toPublic += abi.decode(logs[k].data, (bytes32[])).length;
                continue;
            }
            assertEq(logs[k].topics[0], ALLOWED, "unknown kind of right");
            address to = address(uint160(uint256(logs[k].topics[2])));
            if (to == address(netroom) || to == address(cusdc)) continue;
            uint256 seat = netroom.seatOf(id, to); // reverts for anyone who is not a member
            bytes32 handle = abi.decode(logs[k].data, (bytes32));
            assertTrue(mayRead[handle] & (1 << seat) != 0, "right to something outside the table");
            ++toMembers;
        }
        // 20 debts with two readers each, five values per member (toPay, toReceive, paidIn, ok, whoPaid) and
        // one outcome for five members. The token adds the member's new balance and the amount moved, both ways.
        assertEq(toMembers, 20 * 2 + 5 * 5 + 5 + 5 * 2 * 2);
        assertEq(toPublic, 3);
    }

    /// The same with a carry-over at the end: nobody but the two contracts and the members is ever given a right
    /// that outlasts the transaction, and a member that is left out is given nothing more.
    function test_carryingOverGivesNoRightToAnyoneElse() public {
        uint256 id = _refundedRoom(true);
        vm.recordLogs();
        vm.prank(firms[1]);
        uint256 next = netroom.rerun(id, 15, uint64(block.timestamp + 1 days));
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 toMembers;
        for (uint256 k; k < logs.length; ++k) {
            if (logs[k].emitter != address(acl)) continue;
            assertEq(logs[k].topics[0], ALLOWED, "unknown kind of right");
            address to = address(uint160(uint256(logs[k].topics[2])));
            if (to == address(netroom)) continue;
            assertLt(netroom.seatOf(next, to), 4);
            ++toMembers;
        }
        assertEq(toMembers, 12 * 2, "twelve copies with two readers each");
    }

    // --- opening a value takes two rights ---

    /// A wallet asks for a value in the name of Netroom, so the member and Netroom itself both need a lasting
    /// right to it. Without the second one the member could never open what it is entitled to.
    function _assertOpensThroughNetroom(string memory what, bytes32 handle, uint256 readers) internal {
        assertTrue(handle != 0, string.concat(what, " is empty"));
        assertTrue(
            acl.persistAllowed(handle, address(netroom)), string.concat(what, ": Netroom has no right")
        );
        for (uint256 i; i < FIVE; ++i) {
            if (readers & (1 << i) == 0) continue;
            string memory whose = string.concat(what, " for ", readerNames[i]);
            assertTrue(acl.persistAllowed(handle, firms[i]), string.concat(whose, ": no right"));
            assertTrue(_opens(handle, address(netroom), keys[i]), string.concat(whose, ": does not open"));
        }
    }

    function _checkTableOpensThroughNetroom(uint256 id) internal {
        (string[] memory names, bytes32[] memory handles, uint256[] memory readers) = _table(id);
        uint256 opened;
        for (uint256 k; k < handles.length; ++k) {
            if (readers[k] == NOBODY) continue;
            _assertOpensThroughNetroom(names[k], handles[k], readers[k]);
            ++opened;
        }
        assertEq(opened, 20 + 5 * 6 + 1, "debts, seats and the outcome");
    }

    function test_everythingAMemberMayReadOpensThroughNetroomAfterSettling() public {
        _checkTableOpensThroughNetroom(_finishedRoom(false));
        _checkTableOpensThroughNetroom(_finishedRoom(true));
    }

    function test_everythingAMemberMayReadOpensThroughNetroomAfterARefund() public {
        _checkTableOpensThroughNetroom(_refundedRoom(false));
    }

    function test_everythingAMemberMayReadOpensThroughNetroomWhileTheRoomIsOpen() public {
        uint256 id = _readyRoom(FIVE, false);
        _submitAll(id, _odd());
        for (uint256 i; i < FIVE; ++i) {
            _fund(id, i);
            Netroom.Seat memory s = netroom.getSeat(id, i);
            _assertOpensThroughNetroom("toPay", euint64.unwrap(s.toPay), 1 << i);
            _assertOpensThroughNetroom("toReceive", euint64.unwrap(s.toReceive), 1 << i);
            _assertOpensThroughNetroom("paidIn", euint64.unwrap(s.paidIn), 1 << i);
            _assertOpensThroughNetroom("ok", ebool.unwrap(s.ok), 1 << i);
        }
        _assertOpensThroughNetroom("outcome", ebool.unwrap(netroom.getRoom(id).settledOk), ALL_MEMBERS);
        // The values of a second payment are new ones.
        _fund(id, 1);
        Netroom.Seat memory again = netroom.getSeat(id, 1);
        _assertOpensThroughNetroom("paidIn after a second payment", euint64.unwrap(again.paidIn), 1 << 1);
        _assertOpensThroughNetroom("ok after a second payment", ebool.unwrap(again.ok), 1 << 1);
        _assertOpensThroughNetroom("new outcome", ebool.unwrap(netroom.getRoom(id).settledOk), ALL_MEMBERS);
    }

    function test_refundsHeldMoneyAndCopiedRowsOpenThroughNetroom() public {
        uint256 closed = _refundedRoom(false);
        uint256 id = _readyRoom(FIVE, false);
        _submitAll(id, _odd());
        for (uint256 i; i < 4; ++i) {
            _fund(id, i);
        }
        cusdc.setBlocked(firms[1], true);
        _unwind(id, 4);
        for (uint256 i; i < 4; ++i) {
            if (i == 1) continue;
            bytes32 paidOut = euint64.unwrap(netroom.getSeat(id, i).paidOut);
            _assertOpensThroughNetroom("refund", paidOut, 1 << i);
        }
        _assertOpensThroughNetroom("held", euint64.unwrap(netroom.heldFor(firms[1])), 1 << 1);

        // Copies from a room that was called off are the old values, from a closed one they are new.
        uint256[2] memory from = [id, closed];
        for (uint256 r; r < 2; ++r) {
            vm.prank(firms[0]);
            uint256 next = netroom.rerun(from[r], 31, uint64(block.timestamp + 1 days));
            for (uint256 d; d < FIVE; ++d) {
                for (uint256 c; c < FIVE; ++c) {
                    if (c == d) continue;
                    _assertOpensThroughNetroom("copy", euint64.unwrap(_line(next, d, c)), (1 << d) | (1 << c));
                }
            }
        }
    }

    // --- who learns that somebody was short ---

    /// Seats 0 and 1 cannot pay. The three that paid learn exactly who did. The two that were short learn
    /// nothing about each other or anyone else.
    function test_onlyMembersThatPaidLearnWhoWasShort() public {
        uint256 id = _readyRoom(FIVE, false);
        uint64[][] memory m = _circle();
        m[0][1] = 50_000_000 * USD;
        m[1][2] = 90_000_000 * USD;
        _submitAll(id, m);
        _fundAll(id, FIVE);
        for (uint256 i; i < FIVE; ++i) {
            assertFalse(decrypt(netroom.getRoom(id).settledOk, address(netroom), keys[i]));
            assertEq(euint16.unwrap(netroom.getSeat(id, i).whoPaid), 0, "nothing before closing");
        }
        _settle(id);
        for (uint256 i; i < FIVE; ++i) {
            uint256 seen = decrypt(netroom.getSeat(id, i).whoPaid, address(netroom), keys[i]);
            assertEq(seen, i < 2 ? 0 : 28, "bits 2, 3 and 4");
            assertEq(_balance(firms[i]), START_BALANCE, "refunded");
        }
        // The three that paid can go on by themselves.
        vm.prank(firms[2]);
        uint256 next = netroom.rerun(id, 28, uint64(block.timestamp + 1 days));
        for (uint256 i = 2; i < FIVE; ++i) {
            _fund(next, i);
        }
        vm.prank(firms[2]);
        netroom.settle(next);
        assertTrue(decrypt(netroom.getRoom(next).settledOk, address(netroom), keys[2]));
        assertEq(decrypt(netroom.getSeat(next, 0).whoPaid, address(netroom), keys[2]), 7);
    }

    /// The outcome does not exist until the last member has funded. From then on all members can read it, but
    /// it only becomes public when a room that publishes closes.
    function test_outcomeExistsOnceEveryoneFundedAndIsPublicOnlyAfterClosing() public {
        for (uint256 publish; publish < 2; ++publish) {
            uint256 id = _readyRoom(FIVE, publish == 1);
            _submitAll(id, _odd());
            for (uint256 i; i < FIVE; ++i) {
                assertEq(ebool.unwrap(netroom.getRoom(id).settledOk), 0, "too early");
                _fund(id, i);
            }
            bytes32 outcome = ebool.unwrap(netroom.getRoom(id).settledOk);
            _assertReaders("outcome before closing", outcome, ALL_MEMBERS);
            assertFalse(canAnyoneRead(outcome));
            _settle(id);
            assertEq(ebool.unwrap(netroom.getRoom(id).settledOk), outcome);
            assertEq(canAnyoneRead(outcome), publish == 1);
        }
    }

    // --- what the chain shows ---

    /// Calls Netroom with exactly these bytes as `who` and returns the logs.
    function _send(address who, bytes memory data) internal returns (Vm.Log[] memory) {
        vm.recordLogs();
        vm.prank(who);
        (bool success,) = address(netroom).call(data);
        assertTrue(success);
        return vm.getRecordedLogs();
    }

    /// Two encrypted values may differ in their random-looking part. Chain id, type and version may not.
    function _sameWord(bytes32 a, bytes32 b) internal view returns (bool) {
        if (a == b) return true;
        bool handles = uint64(uint256(a) >> 16) == block.chainid && uint64(uint256(b) >> 16) == block.chainid;
        return handles && uint88(uint256(a)) == uint88(uint256(b));
    }

    function _isMember(bytes32 topic, address who) internal pure returns (bool) {
        return topic == bytes32(uint256(uint160(who)));
    }

    /// The same events from the same contracts, in the same order, with the same number of bytes, and
    /// different only in handles and in which member it was. Input proofs are compared by length.
    function _assertLookAlike(Vm.Log[] memory a, address whoA, Vm.Log[] memory b, address whoB)
        internal
        view
    {
        assertGt(a.length, 0);
        assertEq(a.length, b.length, "number of logs");
        for (uint256 k; k < a.length; ++k) {
            assertEq(a[k].emitter, b[k].emitter, "emitter");
            assertEq(a[k].topics.length, b[k].topics.length, "topics");
            assertEq(a[k].topics[0], b[k].topics[0], "topic0");
            assertEq(a[k].data.length, b[k].data.length, "data length");
            for (uint256 t = 1; t < a[k].topics.length; ++t) {
                if (_isMember(a[k].topics[t], whoA) && _isMember(b[k].topics[t], whoB)) continue;
                assertTrue(_sameWord(a[k].topics[t], b[k].topics[t]), "topic");
            }
            if (a[k].topics[0] == VERIFY_INPUT) continue;
            for (uint256 w = 32; w <= a[k].data.length; w += 32) {
                assertTrue(_sameWord(_wordAt(a[k].data, w), _wordAt(b[k].data, w)), "data");
            }
        }
    }

    function _wordAt(bytes memory data, uint256 at) internal pure returns (bytes32 word) {
        assembly ("memory-safe") {
            word := mload(add(data, at))
        }
    }

    function test_payerAndReceiverLookAlikeWhenTheyFund() public {
        uint64[][] memory m = _odd();
        (uint256 payer, uint256 receiver) = _payerAndReceiver(m);
        uint256 id = _readyRoom(FIVE, false);
        _submitAll(id, m);
        bytes memory data = abi.encodeCall(Netroom.fund, (id, _version(id)));

        // Each funds first, then each funds second, from the same starting point.
        uint256 snap = vm.snapshotState();
        Vm.Log[] memory a = _send(firms[payer], data);
        assertGt(plaintextOf(netroom.getSeat(id, payer).paidIn), 0);
        vm.revertToState(snap);
        Vm.Log[] memory b = _send(firms[receiver], data);
        assertEq(plaintextOf(netroom.getSeat(id, receiver).paidIn), 0);
        vm.revertToState(snap);
        _assertLookAlike(a, firms[payer], b, firms[receiver]);

        for (uint256 i; i < FIVE; ++i) {
            if (i == payer || i == receiver) continue;
            _fund(id, i);
        }
        snap = vm.snapshotState();
        a = _send(firms[payer], data);
        vm.revertToState(snap);
        b = _send(firms[receiver], data);
        _assertLookAlike(a, firms[payer], b, firms[receiver]);
    }

    function test_rowOfZerosLooksLikeAFullRow() public {
        uint256 id = _open(FIVE, false);
        uint64[] memory full = new uint64[](4);
        (full[0], full[1], full[2], full[3]) = (913_000_001, 7, 4_000_000_000_003, 88_000_123);
        (externalEuint64[] memory h, bytes memory p) = _encryptRow(full, firms[0]);
        bytes memory fullData = abi.encodeCall(Netroom.submit, (id, h, p));
        (h, p) = _encryptRow(new uint64[](4), firms[0]);
        bytes memory zeroData = abi.encodeCall(Netroom.submit, (id, h, p));
        assertEq(fullData.length, zeroData.length);

        uint256 snap = vm.snapshotState();
        Vm.Log[] memory a = _send(firms[0], fullData);
        assertEq(plaintextOf(netroom.getLines(id)[3]), 4_000_000_000_003);
        vm.revertToState(snap);
        Vm.Log[] memory b = _send(firms[0], zeroData);
        assertEq(plaintextOf(netroom.getLines(id)[3]), 0);
        _assertLookAlike(a, firms[0], b, firms[0]);
    }

    /// The gas and the size of every log are the same too, whoever pays, whoever receives, and also if nobody
    /// owes anything.
    function test_gasDoesNotDependOnTheAmounts() public {
        uint64[][] memory m = _odd();
        uint64[][] memory turned = _matrix(FIVE);
        for (uint256 i; i < FIVE; ++i) {
            for (uint256 j; j < FIVE; ++j) {
                turned[i][j] = m[j][i];
            }
        }
        uint256 snap = vm.snapshotState();
        (bytes32 shape, uint256 used) = _trace(m);
        vm.revertToState(snap);
        (bytes32 otherShape, uint256 otherUsed) = _trace(turned);
        assertEq(otherShape, shape, "log shapes, payers and receivers changed places");
        assertEq(otherUsed, used, "gas, payers and receivers changed places");
        vm.revertToState(snap);
        (otherShape, otherUsed) = _trace(_matrix(FIVE));
        assertEq(otherShape, shape, "log shapes, nothing owed");
        assertEq(otherUsed, used, "gas, nothing owed");
    }

    /// Emitter, event and data length of every log of a whole run, and the gas of funding and settling.
    function _trace(uint64[][] memory m) internal returns (bytes32 shape, uint256 used) {
        uint256 id = _readyRoom(FIVE, true);
        vm.recordLogs();
        _submitAll(id, m);
        uint32 v = _version(id);
        for (uint256 i; i < FIVE; ++i) {
            vm.prank(firms[i]);
            netroom.fund(id, v);
            used += vm.lastCallGas().gasTotalUsed;
        }
        vm.prank(firms[0]);
        netroom.settle(id);
        used += vm.lastCallGas().gasTotalUsed;
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 k; k < logs.length; ++k) {
            shape = keccak256(abi.encode(shape, logs[k].emitter, logs[k].topics[0], logs[k].data.length));
        }
    }

    /// Runs a room to its end and returns everything it logged.
    function _logsOfRun(uint64[][] memory m) internal returns (Vm.Log[] memory) {
        uint256 id = _open(FIVE, false);
        vm.recordLogs();
        _submitAll(id, m);
        _fundAll(id, FIVE);
        _settle(id);
        return vm.getRecordedLogs();
    }

    function test_wholeRunLooksTheSameWhateverHappened() public {
        uint64[][] memory m = _odd();
        (uint256 payer,) = _payerAndReceiver(m);
        for (uint256 i; i < FIVE; ++i) {
            _give(firms[i], i == payer ? 1 : START_BALANCE);
            _approve(i);
        }
        uint256 snap = vm.snapshotState();
        Vm.Log[] memory refunded = _logsOfRun(m);
        assertFalse(plaintextOf(netroom.getRoom(1).settledOk));
        vm.revertToState(snap);
        Vm.Log[] memory nothingOwed = _logsOfRun(_matrix(FIVE));
        assertTrue(plaintextOf(netroom.getRoom(1).settledOk));
        vm.revertToState(snap);
        _give(firms[payer], START_BALANCE);
        Vm.Log[] memory settled = _logsOfRun(m);
        assertTrue(plaintextOf(netroom.getRoom(1).settledOk));

        _assertLookAlike(refunded, address(0), settled, address(0));
        _assertLookAlike(nothingOwed, address(0), settled, address(0));
    }

    // --- no amount in the clear ---

    /// Whether any of `amounts` appears in `data` at any byte position. Eight bytes are enough to find an
    /// amount written as a uint64 or as any wider type.
    function _contains(bytes memory data, uint256[] memory amounts) internal pure returns (bool) {
        for (uint256 at = 8; at <= data.length; ++at) {
            uint256 value;
            assembly ("memory-safe") {
                value := and(mload(add(data, at)), 0xffffffffffffffff)
            }
            // All amounts in use are below 2**40, which rules out nearly every position at once.
            if (value == 0 || value >> 40 != 0) continue;
            for (uint256 k; k < amounts.length; ++k) {
                if (value == amounts[k]) return true;
            }
        }
        return false;
    }

    /// Every amount in the room that somebody would want to keep to themselves.
    function _amountsOf(uint64[][] memory m) internal pure returns (uint256[] memory amounts) {
        amounts = new uint256[](FIVE * FIVE + FIVE * 5 + 2);
        uint256 k;
        for (uint256 i; i < FIVE; ++i) {
            uint256 owes;
            uint256 owed;
            for (uint256 j; j < FIVE; ++j) {
                amounts[k++] = m[i][j];
                owes += m[i][j];
                owed += m[j][i];
            }
            (uint256 toPay, uint256 toReceive) = _net(m, i);
            amounts[k++] = owes;
            amounts[k++] = owed;
            amounts[k++] = toPay + toReceive;
            amounts[k++] = START_BALANCE - toPay;
            amounts[k++] = START_BALANCE + toReceive;
        }
        (amounts[k], amounts[k + 1]) = _totalsOf(m);
        for (k = 0; k < amounts.length; ++k) {
            require(amounts[k] < 2 ** 40, "too large for _contains");
        }
    }

    function test_noAmountAppearsInAnyEvent() public {
        uint64[][] memory m = _odd();
        uint256[] memory amounts = _amountsOf(m);
        for (uint256 i; i < FIVE; ++i) {
            _give(firms[i], START_BALANCE);
            _approve(i);
        }
        Vm.Log[] memory logs = _logsOfRun(m);
        uint256 proofs;
        for (uint256 k; k < logs.length; ++k) {
            assertFalse(_contains(abi.encodePacked(logs[k].topics), amounts), "amount in a topic");
            bytes memory data = logs[k].data;
            if (logs[k].topics[0] == VERIFY_INPUT) {
                // The FHE contract repeats the input proof in its event. The local stack has no
                // ciphertexts and carries the plain values in the proof instead, so the proof is left out.
                // It also shows that the search does find an amount when there is one.
                (bytes32 input, address who, bytes memory proof, uint8 kind, bytes32 result) =
                    abi.decode(data, (bytes32, address, bytes, uint8, bytes32));
                assertTrue(_contains(proof, amounts), "the search finds nothing");
                data = abi.encode(input, who, kind, result);
                ++proofs;
            }
            assertFalse(_contains(data, amounts), "amount in an event");
        }
        assertEq(proofs, 20);
    }

    function test_noAmountAppearsInCalldata() public {
        uint64[][] memory m = _odd();
        uint256[] memory amounts = _amountsOf(m);
        uint256 id = _open(FIVE, false);
        for (uint256 i; i < FIVE; ++i) {
            uint64[] memory row = new uint64[](4);
            for (uint256 j; j < FIVE; ++j) {
                if (j != i) row[j < i ? j : j - 1] = m[i][j];
            }
            (externalEuint64[] memory h, bytes memory p) = _encryptRow(row, firms[i]);
            // As above: the proof is where the local stack puts what would be the ciphertext.
            assertFalse(_contains(abi.encodeCall(Netroom.submit, (id, h, "")), amounts));
            assertTrue(_contains(p, amounts));
        }
        assertFalse(_contains(abi.encodeCall(Netroom.fund, (id, 5)), amounts));
        assertFalse(_contains(abi.encodeCall(Netroom.settle, (id)), amounts));
    }

    // --- an auditor ---

    /// Whether the holder of `key` can read `handle` in the name of `delegator`.
    function _canReadFor(address delegator, bytes32 handle, address via, uint256 key)
        internal
        returns (bool)
    {
        TransportKeypair memory keypair = generateTransportKeypair();
        address[] memory contracts = new address[](1);
        contracts[0] = via;
        SignedDecryptionPermit memory permit =
            signLegacyDecryptionPermit(key, keypair, contracts, block.timestamp, 1 days, delegator);
        try this.readWithPermit(handle, via, keypair, permit) returns (uint256 value) {
            assertEq(value, _truth(handle), "decrypted to a wrong value");
            return true;
        } catch (bytes memory reason) {
            assertEq(
                bytes4(reason),
                ICleartextErrors.CleartextErrorHandleNotDelegatedForUserDecryption.selector,
                "refused for another reason"
            );
            return false;
        }
    }

    function _appoint(uint256 member, uint64 expiry) internal {
        vm.prank(firms[member]);
        acl.delegateForUserDecryption(auditor, address(netroom), expiry);
    }

    function test_auditorReadsExactlyWhatItsMemberReads() public {
        uint256 id = _finishedRoom(false);
        (string[] memory names, bytes32[] memory handles, uint256[] memory readers) = _table(id);
        for (uint256 k; k < handles.length; ++k) {
            assertFalse(_canReadFor(firms[2], handles[k], address(netroom), auditorKey), names[k]);
        }
        _appoint(2, uint64(block.timestamp + 7 days));
        uint256 seen;
        for (uint256 k; k < handles.length; ++k) {
            bool expected = readers[k] & (1 << 2) != 0;
            assertEq(_canReadFor(firms[2], handles[k], address(netroom), auditorKey), expected, names[k]);
            if (expected) ++seen;
            // Not under its own name, not in the name of another member, and nobody else in its place.
            assertFalse(_canRead(handles[k], auditorKey), names[k]);
            assertFalse(_canReadFor(firms[1], handles[k], address(netroom), auditorKey), names[k]);
            assertFalse(_canReadFor(firms[2], handles[k], address(netroom), strangerKey), names[k]);
        }
        // Four debts it owes, four owed to it, its four amounts, its `ok` and `whoPaid`, and the outcome.
        assertEq(seen, 15);
    }

    function test_auditorOfNetroomCannotReadTheMembersBalance() public {
        _finishedRoom(false);
        _appoint(2, uint64(block.timestamp + 7 days));
        bytes32 balance = euint64.unwrap(cusdc.confidentialBalanceOf(firms[2]));
        assertTrue(_canRead(balance, keys[2]));
        assertFalse(_canReadFor(firms[2], balance, address(cusdc), auditorKey));
        assertFalse(_canReadFor(firms[2], balance, address(netroom), auditorKey));
    }

    /// PRIVACY.md: an auditor sees every room of the member that appointed it, old and new, not just one room.
    function test_limit_auditorSeesEveryRoomOfItsMember() public {
        uint256 earlier = _finishedRoom(false);
        _appoint(2, uint64(block.timestamp + 7 days));
        uint256 later = _finishedRoom(false);
        uint256[2] memory rooms = [earlier, later];
        for (uint256 r; r < 2; ++r) {
            bytes32 own = euint64.unwrap(netroom.getSeat(rooms[r], 2).toPay);
            bytes32 owedToIt = euint64.unwrap(_line(rooms[r], 1, 2));
            bytes32 others = euint64.unwrap(_line(rooms[r], 1, 3));
            assertTrue(_canReadFor(firms[2], own, address(netroom), auditorKey));
            assertTrue(_canReadFor(firms[2], owedToIt, address(netroom), auditorKey));
            assertFalse(_canReadFor(firms[2], others, address(netroom), auditorKey));
        }
    }

    function test_auditorReadsNothingAfterBeingDismissed() public {
        uint256 id = _finishedRoom(false);
        _appoint(2, uint64(block.timestamp + 7 days));
        (, bytes32[] memory handles, uint256[] memory readers) = _table(id);
        bytes32 toPay = euint64.unwrap(netroom.getSeat(id, 2).toPay);
        assertTrue(_canReadFor(firms[2], toPay, address(netroom), auditorKey));

        vm.roll(block.number + 1); // the ACL takes one change per block
        vm.prank(firms[2]);
        acl.revokeDelegationForUserDecryption(auditor, address(netroom));
        for (uint256 k; k < handles.length; ++k) {
            if (readers[k] & (1 << 2) == 0) continue;
            assertFalse(_canReadFor(firms[2], handles[k], address(netroom), auditorKey));
        }
        assertTrue(_canRead(toPay, keys[2]), "the member itself keeps its access");
    }

    function test_auditorReadsNothingAfterTheExpiry() public {
        uint256 id = _finishedRoom(false);
        uint64 expiry = uint64(block.timestamp + 7 days);
        _appoint(2, expiry);
        (, bytes32[] memory handles, uint256[] memory readers) = _table(id);
        vm.warp(expiry - 1);
        assertTrue(
            _canReadFor(firms[2], euint64.unwrap(netroom.getSeat(id, 2).toPay), address(netroom), auditorKey)
        );
        vm.warp(expiry + 1);
        for (uint256 k; k < handles.length; ++k) {
            if (readers[k] & (1 << 2) == 0) continue;
            assertFalse(_canReadFor(firms[2], handles[k], address(netroom), auditorKey));
        }
    }
}
