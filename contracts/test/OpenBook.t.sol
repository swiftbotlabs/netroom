// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {OpenBook} from "../src/practice/OpenBook.sol";

/// The other half of Leaks.t.sol: without encryption there is nothing to break.
contract OpenBookTest is Test {
    uint256 private constant UNIT = 1e6;

    /// The table on the start page (app/src/lib/example.ts).
    function _example() private pure returns (uint256[25] memory debts) {
        uint16[25] memory dollars = [
            uint16(0), 4200, 0, 900, 0,
            0, 0, 6480, 1250, 0,
            1310, 0, 0, 6900, 1020,
            0, 1700, 0, 0, 6350,
            3850, 3900, 0, 0, 0
        ];
        for (uint256 i; i < 25; ++i) debts[i] = dollars[i] * UNIT;
    }

    function test_totalsOfTheExample() public {
        (uint256 owed, uint256 paid) = new OpenBook(_example()).totals();
        assertEq(owed, 37_860 * UNIT);
        assertEq(paid, 3_130 * UNIT);
    }

    function test_aStrangerReadsEveryPrivateDebt() public {
        uint256[25] memory debts = _example();
        address book = address(new OpenBook(debts));
        for (uint256 slot; slot < 25; ++slot) assertEq(uint256(vm.load(book, bytes32(slot))), debts[slot]);
    }

    function testFuzz_aStrangerReadsAnyDebt(uint256[25] memory debts, uint256 slot) public {
        for (uint256 firm; firm < 5; ++firm) debts[firm * 6] = 0;
        slot = bound(slot, 0, 24);
        assertEq(uint256(vm.load(address(new OpenBook(debts)), bytes32(slot))), debts[slot]);
    }

    function test_noFirmOwesItself() public {
        uint256[25] memory debts;
        debts[12] = 1;
        vm.expectRevert(abi.encodeWithSelector(OpenBook.OwesItself.selector, 2));
        new OpenBook(debts);
    }
}
