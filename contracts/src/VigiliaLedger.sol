// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";

/// @title VigiliaLedger
/// @notice Anchors a hash of every paid Vigilia response so anyone can later prove exactly what
///         Vigilia returned, for which token, from which feed reading, and when.
/// @dev Holds no funds, makes no external calls, has no upgrade path. Storage is two mappings;
///      everything else lives in the `Attested` event.
contract VigiliaLedger is Ownable2Step {
    enum FeedStatus {
        LIVE,
        FROZEN,
        STALE,
        PAUSED
    }

    enum RiskBand {
        UNKNOWN,
        LOW,
        MODERATE,
        HIGH,
        SEVERE
    }

    struct Attestation {
        bytes32 requestId; // keccak256 of the API's UUID string
        bytes32 responseHash; // keccak256 of RFC 8785 canonical JSON of the response body (minus "attestation")
        address token; // B20 token address
        uint64 feedUpdatedAt; // Chainlink updatedAt used for the answer
        int256 feedAnswer; // Chainlink answer used (8 decimals)
        FeedStatus status;
        RiskBand band;
        uint8 route; // 1 quote, 2 risk, 3 advise; 4 is reserved for a later route
    }

    uint256 public constant MAX_BATCH = 50;
    uint8 public constant MAX_ROUTE = 4;

    mapping(bytes32 requestId => uint64 timestamp) public attestedAt;
    mapping(address account => bool allowed) public isAttester;

    event Attested(
        bytes32 indexed requestId,
        address indexed token,
        bytes32 responseHash,
        uint64 feedUpdatedAt,
        int256 feedAnswer,
        FeedStatus status,
        RiskBand band,
        uint8 route,
        uint64 attestedAt
    );
    event AttesterSet(address indexed attester, bool allowed);

    error NotAttester();
    error AlreadyAttested(bytes32 requestId);
    error EmptyBatch();
    error BatchTooLarge(uint256 size);
    error ZeroRequestId();
    error ZeroToken();
    error InvalidRoute(uint8 route);
    error RenounceDisabled();

    constructor(address initialOwner) Ownable(initialOwner) {}

    modifier onlyAttester() {
        if (!isAttester[msg.sender]) revert NotAttester();
        _;
    }

    function attest(Attestation calldata a) external onlyAttester {
        _attest(a);
    }

    function attestBatch(Attestation[] calldata items) external onlyAttester {
        uint256 n = items.length;
        if (n == 0) revert EmptyBatch();
        if (n > MAX_BATCH) revert BatchTooLarge(n);
        for (uint256 i; i < n; ++i) {
            _attest(items[i]);
        }
    }

    function setAttester(address attester, bool allowed) external onlyOwner {
        isAttester[attester] = allowed;
        emit AttesterSet(attester, allowed);
    }

    /// @notice Disabled: without an owner no attester could ever be added or removed again.
    function renounceOwnership() public view override onlyOwner {
        revert RenounceDisabled();
    }

    function _attest(Attestation calldata a) private {
        // A record nobody can look up, or that names no token or route, proves nothing.
        if (a.requestId == bytes32(0)) revert ZeroRequestId();
        if (a.token == address(0)) revert ZeroToken();
        if (a.route == 0 || a.route > MAX_ROUTE) revert InvalidRoute(a.route);
        if (attestedAt[a.requestId] != 0) revert AlreadyAttested(a.requestId);
        uint64 nowTs = uint64(block.timestamp);
        attestedAt[a.requestId] = nowTs;
        emit Attested(a.requestId, a.token, a.responseHash, a.feedUpdatedAt, a.feedAnswer, a.status, a.band, a.route, nowTs);
    }
}
