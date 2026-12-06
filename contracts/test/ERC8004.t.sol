// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;
import {Test} from "forge-std/Test.sol";
import {ERC8004IdentityMock} from "../src/mocks/ERC8004IdentityMock.sol";
import {ERC8004ReputationMock} from "../src/mocks/ERC8004ReputationMock.sol";

contract ERC8004Test is Test {
    ERC8004IdentityMock identity = new ERC8004IdentityMock();
    ERC8004ReputationMock reputation = new ERC8004ReputationMock(identity);
    uint256 id;

    function setUp() public {
        ERC8004IdentityMock.MetadataEntry[] memory metadata = new ERC8004IdentityMock.MetadataEntry[](1);
        metadata[0] = ERC8004IdentityMock.MetadataEntry("ens", bytes("research.eth"));
        id = identity.register("https://example.com/agent.json", metadata);
    }

    function test_registrationAndTransfer() public {
        assertEq(identity.ownerOf(id), address(this));
        assertEq(identity.getMetadata(id, "ens"), "research.eth");
        assertEq(identity.getAgentWallet(id), address(this));
        identity.transferFrom(address(this), address(1), id);
        assertEq(identity.getAgentWallet(id), address(0));
    }

    function _feedback() private {
        reputation.giveFeedback(id, 125e6, 6, "revenue7d", "perp2ai", "service", "report", bytes32(uint256(7)));
    }

    function test_rejectSelfFeedbackAndSummarizeOnlyRequestedClients() public {
        vm.expectRevert("self-feedback");
        _feedback();
        identity.setApprovalForAll(address(1), true);
        vm.prank(address(1));
        vm.expectRevert("self-feedback");
        _feedback();
        vm.prank(address(2));
        _feedback();
        vm.prank(address(3));
        _feedback();
        address[] memory clients = new address[](1);
        clients[0] = address(2);
        (uint64 count, int128 value, uint8 decimals) = reputation.getSummary(id, clients, "revenue7d", "perp2ai");
        assertEq(count, 1);
        assertEq(value, 125e6);
        assertEq(decimals, 6);
    }
}
