// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {FHE, euint32, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";
import {Netroom} from "../Netroom.sol";

interface IMintableERC20 is IERC20 {
    function mint(address to, uint256 amount) external;
}

interface IWrapper is IERC7984 {
    function underlying() external view returns (address);
    function rate() external view returns (uint256);
    function wrap(address to, uint256 amount) external returns (euint64);
}

/// @title PracticePartner
/// @notice A pretend firm for the practice room. It is an ordinary room member with no special rights: it
/// submits a row, funds and gets paid through the same functions as everybody else.
contract PracticePartner is ZamaBscConfig {
    address public immutable desk;
    Netroom public immutable netroom;

    error OnlyDesk();

    constructor(Netroom netroom_) {
        desk = msg.sender;
        netroom = netroom_;
        netroom_.token().setOperator(address(netroom_), type(uint48).max);
    }

    /// @notice Enters debts of `base[k]` plus 0 to 1,023 whole dollars drawn at random under encryption. The
    /// base is public (it is in this file), the random part is not. Where the base is zero, the firm owes
    /// nothing in half of all rooms, and nobody can tell which rooms these are.
    function submit(uint256 roomId, uint32[] calldata base) external {
        if (msg.sender != desk) revert OnlyDesk();
        externalEuint64[] memory row = new externalEuint64[](base.length);
        for (uint256 k; k < base.length; ++k) {
            euint32 dollars = FHE.randEuint32(1024);
            if (base[k] == 0) dollars = FHE.select(FHE.lt(dollars, uint32(512)), FHE.asEuint32(0), dollars);
            euint64 amount = FHE.asEuint64(FHE.mul(dollars, uint32(1e6)));
            if (base[k] != 0) amount = FHE.add(amount, uint64(base[k]) * 1e6);
            FHE.allowTransient(amount, address(netroom));
            row[k] = FHE.toExternal(amount);
        }
        netroom.submit(roomId, row, "");
    }

    function fund(uint256 roomId, uint32 version) external {
        if (msg.sender != desk) revert OnlyDesk();
        netroom.fund(roomId, version);
    }

    /// @notice Hands everything this firm holds to the desk.
    function empty() external {
        if (msg.sender != desk) revert OnlyDesk();
        IERC7984 token = netroom.token();
        euint64 all = token.confidentialBalanceOf(address(this));
        if (!FHE.isInitialized(all)) return;
        FHE.allowTransient(all, address(token));
        token.confidentialTransfer(desk, all);
    }
}

/// @title PracticeDesk
/// @notice Testnet only. Lets one visitor see a whole room through, with four pretend firms as the other
/// members and free test money. It works on the public Netroom contract and has no special rights there.
contract PracticeDesk is ZamaBscConfig {
    uint256 public constant PARTNERS = 4;
    uint256 public constant STARTS_PER_REFILL = 40;
    uint256 public constant REFILL = 1_000_000e6;
    uint64 public constant GIFT = 5_000e6;
    uint64 public constant WINDOW = 2 hours;
    bytes32 public constant TERMS = keccak256("Netroom practice room: pretend firms, test money");

    Netroom public immutable netroom;
    IWrapper public immutable token;

    /// @notice Alder Mills, Birch Freight, Cedar Packaging and Dune Retail.
    PracticePartner[PARTNERS] public partners;

    /// @notice Stands in for Dune Retail in the "one firm can't pay" run. Anyone could send it test money, so
    /// the desk empties it right before it pays in.
    PracticePartner public immutable brokePartner;

    /// @notice Starts left before the desk mints itself more test money.
    uint256 public startsLeft;

    mapping(uint256 roomId => bool) public isPractice;

    event PracticeStarted(uint256 indexed roomId, address indexed visitor, bool shortfall);
    event Refilled(address indexed by);

    error NotPractice(uint256 roomId);
    error VisitorFirst();

    constructor(Netroom netroom_) {
        netroom = netroom_;
        token = IWrapper(address(netroom_.token()));
        for (uint256 i; i < PARTNERS; ++i) {
            partners[i] = new PracticePartner(netroom_);
        }
        brokePartner = new PracticePartner(netroom_);
    }

    /// @notice Opens a room with the caller in seat 0 and four pretend firms, gives the caller test money,
    /// and has the firms submit their rows. The caller still has to submit, fund and settle.
    /// @param shortfall If true, the last firm has no money, so the room refunds everyone. (Unless the
    /// visitor says it owes that firm so much that the firm has nothing left to pay, which is netting at work.)
    function start(bool shortfall) external returns (uint256 roomId) {
        if (startsLeft == 0) refill();
        --startsLeft;

        address[] memory members = new address[](PARTNERS + 1);
        members[0] = msg.sender;
        for (uint256 i; i < PARTNERS; ++i) {
            members[i + 1] = address(partners[i]);
        }
        if (shortfall) members[PARTNERS] = address(brokePartner);

        roomId = netroom.open(members, uint64(block.timestamp) + WINDOW, true, TERMS);
        isPractice[roomId] = true;

        for (uint256 i; i < PARTNERS; ++i) {
            PracticePartner(members[i + 1]).submit(roomId, _base(i, shortfall));
        }

        euint64 gift = FHE.asEuint64(GIFT);
        FHE.allowTransient(gift, address(token));
        token.confidentialTransfer(msg.sender, gift);

        emit PracticeStarted(roomId, msg.sender, shortfall);
    }

    /// @notice Has the pretend firms agree to the rows and pay in. Anyone may call it once the visitor has
    /// funded. If the visitor then leaves, anyone can settle after the deadline.
    function partnersFund(uint256 roomId) external {
        uint256 origin = roomId;
        // A practice room that was run again keeps its status.
        while (!isPractice[origin]) {
            origin = netroom.getRoom(origin).previous;
            if (origin == 0) revert NotPractice(roomId);
        }
        Netroom.Room memory room = netroom.getRoom(roomId);
        address[] memory members = netroom.getMembers(roomId);
        for (uint256 i; i < members.length; ++i) {
            if (!_isPartner(members[i])) {
                if (room.funded & (1 << i) == 0) revert VisitorFirst();
            }
        }
        for (uint256 i; i < members.length; ++i) {
            if (_isPartner(members[i]) && room.funded & (1 << i) == 0) {
                if (members[i] == address(brokePartner)) brokePartner.empty();
                PracticePartner(members[i]).fund(roomId, room.version);
            }
        }
    }

    /// @notice Mints free test USDC, wraps it and tops up the desk and the firms. Anyone may call it.
    function refill() public {
        IMintableERC20 usdc = IMintableERC20(token.underlying());
        for (uint256 i; i <= PARTNERS; ++i) {
            usdc.mint(address(this), REFILL);
            usdc.approve(address(token), REFILL);
            token.wrap(i == PARTNERS ? address(this) : address(partners[i]), REFILL);
        }
        startsLeft = STARTS_PER_REFILL;
        emit Refilled(msg.sender);
    }

    /// @notice The five addresses the desk controls, for apps that want to name them.
    function partnerList() external view returns (address[] memory list) {
        list = new address[](PARTNERS + 1);
        for (uint256 i; i < PARTNERS; ++i) {
            list[i] = address(partners[i]);
        }
        list[PARTNERS] = address(brokePartner);
    }

    function _isPartner(address who) private view returns (bool) {
        for (uint256 i; i < PARTNERS; ++i) {
            if (who == address(partners[i])) return true;
        }
        return who == address(brokePartner);
    }

    /// @dev Smallest amount each firm owes the others, in whole dollars, in seat order without itself:
    /// visitor, Alder, Birch, Cedar, Dune. Up to 1,023 is added at random. In the shortfall row Dune owes
    /// more than it is owed for every possible draw, as long as the visitor owes it no more than 331. The debts mostly run in a
    /// circle, which is when netting saves the most. It is an example, not a claim about real firms.
    function _base(uint256 partner, bool shortfall) private pure returns (uint32[] memory base) {
        base = new uint32[](PARTNERS);
        if (partner == 0) {
            (base[0], base[1], base[2], base[3]) = (0, 6_000, 800, 0);
        } else if (partner == 1) {
            (base[0], base[1], base[2], base[3]) = (900, 0, 6_400, 700);
        } else if (partner == 2) {
            (base[0], base[1], base[2], base[3]) = (0, 1_200, 0, 5_800);
        } else if (shortfall) {
            (base[0], base[1], base[2], base[3]) = (4_900, 4_400, 0, 600);
        } else {
            (base[0], base[1], base[2], base[3]) = (3_300, 1_500, 0, 0);
        }
    }
}
