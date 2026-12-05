// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

/// @notice Hedera Schedule Service system contract (0x16b), HIP-1215 generalized scheduled calls.
///         Lets a contract schedule a future call to itself, executed by the network even when no
///         off-chain bot is running.
interface IHederaScheduleService {
    function scheduleCall(address to, uint256 expirySecond, uint256 gasLimit, uint64 value, bytes memory callData)
        external
        returns (int64 responseCode, address scheduleAddress);

    function hasScheduleCapacity(uint256 expirySecond, uint256 gasLimit) external view returns (bool);
}
