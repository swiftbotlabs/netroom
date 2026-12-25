// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {FhevmHCUMeter} from "@fhevm/forge/IFhevm.sol";
import {euint64, externalEuint64} from "encrypted-types/EncryptedTypes.sol";
import {console} from "forge-std/console.sol";
import {Netroom} from "../src/Netroom.sol";
import {Base} from "./Base.t.sol";

/// Every step of the largest room has to fit inside BSC's limits: 20M HCU per transaction, 5M HCU of
/// depth, and 16,777,216 gas per transaction (EIP-7825). Gas here is measured on the local FHE stack,
/// which does more work per operation than the live coprocessor contract, so it is an upper bound.
contract LimitsTest is Base {
    uint256 internal constant MAX_HCU = 20_000_000;
    uint256 internal constant MAX_DEPTH = 5_000_000;
    uint256 internal constant MAX_TX_GAS = 16_777_216;

    bool internal quiet;

    // One test per size, so that they run side by side. Run with -vv to see the table.

    function test_everyStepFitsWithThreeMembers() public {
        _table(3);
    }

    function test_everyStepFitsWithFiveMembers() public {
        _table(5);
    }

    function test_everyStepFitsWithTenMembers() public {
        assertEq(netroom.MAX_MEMBERS(), 10);
        _table(10);
    }

    function test_everyStepFitsAtTheSizesInBetween() public {
        quiet = true;
        uint256[5] memory sizes = [uint256(4), 6, 7, 8, 9];
        for (uint256 k; k < 5; ++k) {
            uint256 snap = vm.snapshotState();
            _table(sizes[k]);
            vm.revertToState(snap);
        }
    }

    /// The dearest settle there is: totals are published, all members but one are blocked by the token, and
    /// all of them already have money waiting from an earlier room.
    function test_settleFitsWhenNinePayoutsAreHeldOnTopOfOldOnes() public {
        uint256 n = 10;
        uint256 first = _readyRoom(n, true);
        uint256 second = _open(n, true);
        uint64[][] memory m = _matrix(n);
        for (uint256 i; i < n; ++i) {
            m[i][(i + 1) % n] = uint64(i + 1) * 100 * USD;
        }
        _submitAll(first, m);
        _submitAll(second, m);
        _fundAll(first, n);
        _fundAll(second, n);
        for (uint256 i; i < 9; ++i) {
            cusdc.setBlocked(firms[i], true);
        }
        _settle(first);
        _begin(0);
        netroom.settle(second);
        _end("settle, 9 held");

        uint256 sum;
        for (uint256 i; i < n; ++i) {
            cusdc.setBlocked(firms[i], false);
            sum += _held(firms[i]);
        }
        assertEq(_balance(address(netroom)), sum);
        for (uint256 i; i < 9; ++i) {
            vm.prank(firms[i]);
            netroom.claimHeld(firms[i]);
        }
        assertEq(_balance(address(netroom)), 0);
    }

    // --- measuring ---

    /// Runs three rooms of n members: one that settles, one with a top-up at the end that is then carried
    /// over, and one that is called off. Checks every kind of transaction and prints one line for each.
    function _table(uint256 n) internal {
        if (!quiet) {
            console.log(string.concat("members ", vm.toString(n)));
            console.log("  step                          gas         HCU       depth");
        }
        uint256 id = _readyRoom(n, n >= netroom.MIN_MEMBERS_TO_PUBLISH());
        uint256 carried = _open(n, n >= netroom.MIN_MEMBERS_TO_PUBLISH());
        uint64[][] memory m = _debts(n);

        _measureSubmit(id, m);
        for (uint256 i = 1; i < n; ++i) {
            _submit(id, m, i);
        }
        _submitAll(carried, m);
        uint32 v = _version(id);
        for (uint256 i; i < n; ++i) {
            _begin(i);
            netroom.fund(id, v);
            _end(i == 0 ? "fund, first" : i == n - 1 ? "fund, last" : "");
        }
        _begin(1);
        netroom.fund(id, v);
        _end("fund again, all in");
        _begin(0);
        netroom.settle(id);
        _end("settle");
        assertTrue(_settled(id));
        if (n >= netroom.MIN_MEMBERS_TO_PUBLISH()) _measureRecord(id);

        // Copies from a closed room are worked out one by one, those from an unwound room are not.
        _begin(0);
        uint256 next = netroom.rerun(id, (1 << n) - 1, uint64(block.timestamp + 1 days));
        _end("rerun, closed room");
        for (uint256 i; i < n - 1; ++i) {
            _fund(next, i);
        }
        uint256 snap = vm.snapshotState();
        // In the same block the copies would be the same ciphertexts as before, which is cheaper.
        vm.roll(block.number + 1);
        vm.warp(block.timestamp + 1);
        _begin(0);
        netroom.rerun(id, (1 << n) - 1, uint64(block.timestamp + 1 days));
        _end("rerun, replacing one");
        vm.revertToState(snap);
        _begin(0);
        netroom.unwind(next);
        _end("unwind, all but one in");

        for (uint256 i; i < n - 1; ++i) {
            _fund(carried, i);
        }
        cusdc.setBlocked(firms[0], true);
        _begin(0);
        netroom.unwind(carried);
        _end("");
        cusdc.setBlocked(firms[0], false);
        _begin(0);
        netroom.claimHeld(firms[0]);
        _end("claimHeld");
        _begin(0);
        netroom.rerun(carried, (1 << n) - 1, uint64(block.timestamp + 1 days));
        _end("rerun, unwound room");
    }

    function _debts(uint256 n) internal pure returns (uint64[][] memory m) {
        m = _matrix(n);
        for (uint256 i; i < n; ++i) {
            for (uint256 j; j < n; ++j) {
                if (i != j) m[i][j] = uint64((i * 7 + j * 3 + 1) % 11) * 100 * USD;
            }
        }
        // Firm 0 has to pay in, so that it has something to get back or to have held.
        m[0][n - 1] += 10_000 * USD;
    }

    function _measureSubmit(uint256 id, uint64[][] memory m) internal {
        uint256 n = m.length;
        uint64[] memory row = new uint64[](n - 1);
        for (uint256 k; k < n - 1; ++k) {
            row[k] = m[0][k + 1];
        }
        (externalEuint64[] memory h, bytes memory p) = _encryptRow(row, firms[0]);
        _begin(0);
        netroom.submit(id, h, p);
        _end("submit");
    }

    function _measureRecord(uint256 id) internal {
        (bool ok, uint64 gross, uint64 net, bytes memory proof) = _publicTotals(id);
        _begin(0);
        netroom.recordTotals(id, ok, gross, net, proof);
        _end("recordTotals");
    }

    /// The next call is one transaction of firm i.
    function _begin(uint256 i) internal {
        resetHCU();
        vm.prank(firms[i]);
    }

    /// Checks the call just made and prints it, unless it has no label.
    function _end(string memory label) internal {
        uint256 used = vm.lastCallGas().gasTotalUsed;
        FhevmHCUMeter memory h = lastHCU();
        assertLt(h.transaction, MAX_HCU, "HCU per transaction");
        assertLt(h.maxHandle, MAX_DEPTH, "HCU depth");
        assertLt(used, MAX_TX_GAS, "gas per transaction");
        assertGt(used, 21_000, "nothing was measured");
        if (quiet || bytes(label).length == 0) return;
        console.log(
            string.concat(
                "  ", _left(label, 23), _right(used, 10), _right(h.transaction, 12), _right(h.maxHandle, 12)
            )
        );
    }

    function _left(string memory text, uint256 width) internal pure returns (string memory) {
        while (bytes(text).length < width) {
            text = string.concat(text, " ");
        }
        return text;
    }

    function _right(uint256 number, uint256 width) internal pure returns (string memory text) {
        text = vm.toString(number);
        while (bytes(text).length < width) {
            text = string.concat(" ", text);
        }
    }
}
