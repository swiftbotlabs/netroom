// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ICleartextErrors} from "@fhevm/forge/ICleartextErrors.sol";
import {TestFhevm} from "@fhevm/forge/TestFhevm.sol";
import {EncryptedInput} from "@fhevm/forge/LibEncryptedInput.sol";
import {Plaintexts} from "@fhevm/forge/LibPlaintexts.sol";
import {TypedValue} from "@fhevm/forge/TypedValue.sol";
import {ebool, euint16, euint64, externalEuint64} from "encrypted-types/EncryptedTypes.sol";
import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";
import {Netroom} from "../src/Netroom.sol";
import {TestUSDC, TestConfidentialUSDC} from "./mocks/Tokens.sol";

/// Shared set-up: a fresh Netroom on a local copy of cUSDCMock, helpers to run a room, and helpers that try
/// to open an encrypted value with somebody's key, the way a wallet does.
abstract contract Base is TestFhevm {
    uint64 internal constant USD = 1e6;
    uint64 internal constant START_BALANCE = 1_000_000 * USD;

    TestUSDC internal usdc;
    TestConfidentialUSDC internal cusdc;
    Netroom internal netroom;

    address[] internal firms;
    uint256[] internal keys;
    address internal stranger;
    uint256 internal strangerKey;

    function setUp() public virtual override {
        super.setUp();
        usdc = new TestUSDC();
        cusdc = new TestConfidentialUSDC(IERC20(address(usdc)));
        netroom = new Netroom(cusdc);
        for (uint256 i; i < 12; ++i) {
            (address a, uint256 k) = makeAddrAndKey(string.concat("firm", vm.toString(i)));
            firms.push(a);
            keys.push(k);
        }
        (stranger, strangerKey) = makeAddrAndKey("stranger");
    }

    // --- money ---

    function _give(address to, uint64 amount) internal {
        usdc.mint(to, amount);
        vm.startPrank(to);
        usdc.approve(address(cusdc), amount);
        cusdc.wrap(to, amount);
        vm.stopPrank();
    }

    function _balance(address who) internal returns (uint64) {
        euint64 h = cusdc.confidentialBalanceOf(who);
        return euint64.unwrap(h) == 0 ? 0 : plaintextOf(h);
    }

    // --- rooms ---

    function _group(uint256 n) internal view returns (address[] memory g) {
        g = new address[](n);
        for (uint256 i; i < n; ++i) {
            g[i] = firms[i];
        }
    }

    function _open(uint256 n, bool publishTotals) internal returns (uint256 id) {
        id = netroom.open(_group(n), uint64(block.timestamp + 1 days), publishTotals, bytes32("terms"));
    }

    /// Opens a room of n firms that each hold START_BALANCE and have approved Netroom.
    function _readyRoom(uint256 n, bool publishTotals) internal returns (uint256 id) {
        for (uint256 i; i < n; ++i) {
            _give(firms[i], START_BALANCE);
            _approve(i);
        }
        id = _open(n, publishTotals);
    }

    function _approve(uint256 i) internal {
        vm.prank(firms[i]);
        cusdc.setOperator(address(netroom), uint48(block.timestamp + 60 days));
    }

    function _encryptRow(uint64[] memory row, address who)
        internal
        returns (externalEuint64[] memory handles, bytes memory proof)
    {
        TypedValue[] memory values = new TypedValue[](row.length);
        for (uint256 k; k < row.length; ++k) {
            values[k] = tvUint64(row[k]);
        }
        EncryptedInput memory input = encryptValues(values, address(netroom), who);
        handles = new externalEuint64[](row.length);
        for (uint256 k; k < row.length; ++k) {
            handles[k] = input.externalEuint64At(k);
        }
        proof = input.inputProof();
    }

    /// Submits row `i` of a full n x n matrix (diagonal ignored).
    function _submit(uint256 id, uint64[][] memory owes, uint256 i) internal {
        uint64[] memory row = new uint64[](owes.length - 1);
        for (uint256 j; j < owes.length; ++j) {
            if (j != i) row[j < i ? j : j - 1] = owes[i][j];
        }
        (externalEuint64[] memory handles, bytes memory proof) = _encryptRow(row, firms[i]);
        vm.prank(firms[i]);
        netroom.submit(id, handles, proof);
    }

    function _submitAll(uint256 id, uint64[][] memory owes) internal {
        for (uint256 i; i < owes.length; ++i) {
            _submit(id, owes, i);
        }
    }

    function _version(uint256 id) internal view returns (uint32) {
        return netroom.getRoom(id).version;
    }

    function _fund(uint256 id, uint256 i) internal {
        uint32 v = _version(id);
        vm.prank(firms[i]);
        netroom.fund(id, v);
    }

    function _fundAll(uint256 id, uint256 n) internal {
        for (uint256 i; i < n; ++i) {
            _fund(id, i);
        }
    }

    function _settle(uint256 id) internal {
        vm.prank(firms[0]);
        netroom.settle(id);
    }

    function _unwind(uint256 id, uint256 i) internal {
        vm.prank(firms[i]);
        netroom.unwind(id);
    }

    function _held(address who) internal returns (uint64) {
        euint64 h = netroom.heldFor(who);
        return euint64.unwrap(h) == 0 ? 0 : plaintextOf(h);
    }

    function _settled(uint256 id) internal returns (bool) {
        return plaintextOf(netroom.getRoom(id).settledOk);
    }

    /// The entry `debtor -> creditor`, by seat.
    function _line(uint256 id, uint256 debtor, uint256 creditor) internal view returns (euint64) {
        return netroom.getLines(id)[debtor * netroom.getMembers(id).length + creditor];
    }

    // --- opening values with a key ---

    /// External, so that a refusal can be caught.
    function readWithKey(bytes32 handle, address via, uint256 key) external returns (uint256) {
        bytes32[] memory h = new bytes32[](1);
        h[0] = handle;
        return abi.decode(decrypt(h, via, key).abiEncoded(), (uint256));
    }

    function _truth(bytes32 handle) internal returns (uint256) {
        uint8 kind = uint8(handle[30]);
        if (kind == 0) return plaintextOf(ebool.wrap(handle)) ? 1 : 0;
        if (kind == 3) return plaintextOf(euint16.wrap(handle));
        assertEq(kind, 5, "a type these tests do not know");
        return plaintextOf(euint64.wrap(handle));
    }

    /// Whether the holder of `key` can open `handle` with a request that names the contract `via`. That takes
    /// a lasting right for the member and one for the contract. A refusal for any other reason fails the test.
    function _opens(bytes32 handle, address via, uint256 key) internal returns (bool) {
        try this.readWithKey(handle, via, key) returns (uint256 value) {
            assertEq(value, _truth(handle), "decrypted to a wrong value");
            return true;
        } catch (bytes memory reason) {
            bytes4 why = bytes4(reason);
            assertTrue(
                why == ICleartextErrors.CleartextErrorUserNotAuthorizedForDecrypt.selector
                    || why == ICleartextErrors.CleartextErrorContractNotAuthorizedForDecrypt.selector,
                "refused for another reason"
            );
            return false;
        }
    }

    /// Whether the holder of `key` can open `handle` at all: through Netroom or through the token.
    function _canRead(bytes32 handle, uint256 key) internal returns (bool) {
        return _opens(handle, address(netroom), key) || _opens(handle, address(cusdc), key);
    }

    function _canRead(euint64 value, uint256 key) internal returns (bool) {
        return _canRead(euint64.unwrap(value), key);
    }

    function _canRead(euint16 value, uint256 key) internal returns (bool) {
        return _canRead(euint16.unwrap(value), key);
    }

    function _canRead(ebool value, uint256 key) internal returns (bool) {
        return _canRead(ebool.unwrap(value), key);
    }

    // --- plain arithmetic to compare against ---

    function _matrix(uint256 n) internal pure returns (uint64[][] memory m) {
        m = new uint64[][](n);
        for (uint256 i; i < n; ++i) {
            m[i] = new uint64[](n);
        }
    }

    /// Five firms whose debts mostly run in a circle.
    function _circle() internal pure returns (uint64[][] memory m) {
        m = _matrix(5);
        m[0][1] = 4_200 * USD;
        m[0][3] = 900 * USD;
        m[1][2] = 6_300 * USD;
        m[1][3] = 800 * USD;
        m[2][0] = 1_100 * USD;
        m[2][3] = 6_700 * USD;
        m[2][4] = 700 * USD;
        m[3][1] = 1_400 * USD;
        m[3][4] = 6_100 * USD;
        m[4][0] = 3_900 * USD;
        m[4][1] = 1_600 * USD;
    }

    function _net(uint64[][] memory m, uint256 i) internal pure returns (uint256 toPay, uint256 toReceive) {
        uint256 owes;
        uint256 owed;
        for (uint256 j; j < m.length; ++j) {
            if (j == i) continue;
            owes += m[i][j];
            owed += m[j][i];
        }
        if (owes > owed) toPay = owes - owed;
        else toReceive = owed - owes;
    }

    function _totalsOf(uint64[][] memory m) internal pure returns (uint256 gross, uint256 net) {
        for (uint256 i; i < m.length; ++i) {
            for (uint256 j; j < m.length; ++j) {
                if (i != j) gross += m[i][j];
            }
            (uint256 toPay,) = _net(m, i);
            net += toPay;
        }
    }

    /// The part of a matrix between the members whose bit is set in `keep`.
    function _between(uint64[][] memory m, uint256 keep) internal pure returns (uint64[][] memory kept) {
        uint256[] memory who = _seatsOf(m.length, keep);
        kept = _matrix(who.length);
        for (uint256 d; d < who.length; ++d) {
            for (uint256 c; c < who.length; ++c) {
                kept[d][c] = m[who[d]][who[c]];
            }
        }
    }

    /// The numbers below n whose bit is set in `keep`.
    function _seatsOf(uint256 n, uint256 keep) internal pure returns (uint256[] memory who) {
        uint256 count;
        for (uint256 i; i < n; ++i) {
            if (keep & (1 << i) != 0) ++count;
        }
        who = new uint256[](count);
        uint256 k;
        for (uint256 i; i < n; ++i) {
            if (keep & (1 << i) != 0) who[k++] = i;
        }
    }

    /// What anyone can get from Zama's public decryption for a closed room: three values and one proof.
    function _publicTotals(uint256 id)
        internal
        returns (bool settled, uint64 gross, uint64 net, bytes memory proof)
    {
        Netroom.Room memory r = netroom.getRoom(id);
        Plaintexts memory clear;
        (clear, proof) = decryptPublicWithSignatures(
            ebool.unwrap(r.settledOk), euint64.unwrap(r.gross), euint64.unwrap(r.net)
        );
        settled = clear.boolAt(0);
        gross = clear.uint64At(1);
        net = clear.uint64At(2);
    }
}
