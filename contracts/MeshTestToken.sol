// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import "@openzeppelin/contracts/access/Ownable.sol";
import "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";

/**
 * A test token whose transfers can be signed offline and submitted by someone else.
 *
 * Based on EIPThreeDoubleZeroNine by team-somehow (https://github.com/team-somehow/nonet).
 * That contract kept one list of used nonces for everyone, so a stranger could copy the
 * nonce of a payment they overheard, use it first, and block the payment. Here each
 * sender has their own list, as EIP-3009 specifies.
 */
contract MeshTestToken is ERC20, Ownable {
    uint256 public constant TOTAL_SUPPLY = 1_000_000;

    /// Whether a sender has already used a nonce.
    mapping(address => mapping(bytes32 => bool)) public authorizationState;

    event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce);

    constructor(string memory name, string memory symbol)
        ERC20(name, symbol)
        Ownable(msg.sender)
    {
        _mint(msg.sender, TOTAL_SUPPLY * 10 ** decimals());
    }

    /// Moves tokens using the sender's signature. The caller pays the network fee.
    function transferWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        bytes calldata signature
    ) external {
        require(validAfter <= block.timestamp, "MeshTestToken: not valid yet");
        require(validBefore >= block.timestamp, "MeshTestToken: expired");
        require(!authorizationState[from][nonce], "MeshTestToken: nonce used");

        bytes32 signedHash = MessageHashUtils.toEthSignedMessageHash(
            getMessageHash(from, to, value, validAfter, validBefore, nonce)
        );
        require(ECDSA.recover(signedHash, signature) == from, "MeshTestToken: signature mismatch");

        authorizationState[from][nonce] = true;
        emit AuthorizationUsed(from, nonce);
        _transfer(from, to, value);
    }

    /// Creates tokens. Only the owner, who deployed the contract, can call this.
    function mint(address to, uint256 amount) external onlyOwner {
        _mint(to, amount);
    }

    /// The hash that the sender signs.
    function getMessageHash(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce
    ) public view returns (bytes32) {
        return keccak256(
            abi.encodePacked(from, to, value, validAfter, validBefore, nonce, address(this), block.chainid)
        );
    }
}
