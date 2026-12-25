// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {euint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";
import {ERC7984} from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";
import {
    ERC7984ERC20Wrapper
} from "@openzeppelin/confidential-contracts/token/ERC7984/extensions/ERC7984ERC20Wrapper.sol";

/// Local stand-in for Zama's USDCMock on BSC testnet: free mint, 6 decimals, 1M per call.
contract TestUSDC is ERC20("USDC (Mock)", "USDCMock") {
    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        require(amount <= 1_000_000e6, "mint cap");
        _mint(to, amount);
    }
}

/// Local stand-in for Zama's cUSDCMock on BSC testnet, which is built on the same OpenZeppelin 0.5.3
/// wrapper and whose owner can pause it and block users.
contract TestConfidentialUSDC is ZamaBscConfig, ERC7984ERC20Wrapper {
    bool public paused;
    mapping(address => bool) public blocked;

    error Paused();
    error Blocked(address who);

    constructor(IERC20 usdc) ERC7984("Confidential USDC (Mock)", "cUSDCMock", "") ERC7984ERC20Wrapper(usdc) {}

    function setPaused(bool value) external {
        paused = value;
    }

    function setBlocked(address who, bool value) external {
        blocked[who] = value;
    }

    function _update(address from, address to, euint64 amount) internal override returns (euint64) {
        if (paused) revert Paused();
        if (blocked[from]) revert Blocked(from);
        if (blocked[to]) revert Blocked(to);
        return super._update(from, to, amount);
    }
}
