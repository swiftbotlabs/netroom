// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title  The practice room without encryption
/// @notice For comparison only. It holds the made-up debts from Netroom's start page in an ordinary contract and
///         nets them the way Netroom does. Nothing in Netroom uses it, and it holds no money.
/// @dev    `private` keeps other contracts out. It does not hide anything: every node stores these numbers, so
///         `eth_getStorageAt` gives them to anyone who asks. The debt of firm `d` to firm `c` is in slot `d * 5 + c`.
contract OpenBook {
    uint256 public constant FIRMS = 5;

    /// The first variable on purpose, so that slot 0 is the first debt.
    uint256[FIRMS * FIRMS] private _debts;

    error OwesItself(uint256 firm);

    /// @param debts one row for every firm that owes, in units of 0.000001 dollars
    constructor(uint256[FIRMS * FIRMS] memory debts) {
        for (uint256 firm; firm < FIRMS; ++firm) {
            if (debts[firm * (FIRMS + 1)] != 0) revert OwesItself(firm);
        }
        _debts = debts;
    }

    /// @notice What one payment per firm would settle.
    /// @return owed the sum of all debts
    /// @return paid the sum of what the firms that owe more than they are owed have to pay
    function totals() external view returns (uint256 owed, uint256 paid) {
        for (uint256 firm; firm < FIRMS; ++firm) {
            uint256 toPay;
            uint256 toReceive;
            for (uint256 other; other < FIRMS; ++other) {
                toPay += _debts[firm * FIRMS + other];
                toReceive += _debts[other * FIRMS + firm];
            }
            owed += toPay;
            if (toPay > toReceive) paid += toPay - toReceive;
        }
    }
}
