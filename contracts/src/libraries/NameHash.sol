// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice ENS namehash (EIP-137) for already-normalised names such as "summarizer.eth".
library NameHash {
    error EmptyName();

    function namehash(string memory name) internal pure returns (bytes32 node) {
        bytes memory b = bytes(name);
        if (b.length == 0) revert EmptyName();
        uint256 end = b.length;
        for (uint256 i = b.length; i > 0; i--) {
            if (b[i - 1] == ".") {
                node = keccak256(abi.encodePacked(node, _labelHash(b, i, end)));
                end = i - 1;
            }
        }
        node = keccak256(abi.encodePacked(node, _labelHash(b, 0, end)));
    }

    function _labelHash(bytes memory b, uint256 start, uint256 end) private pure returns (bytes32 h) {
        if (end <= start) revert EmptyName();
        assembly {
            h := keccak256(add(add(b, 32), start), sub(end, start))
        }
    }
}
