// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {AgentRegistrar} from "../src/AgentRegistrar.sol";
import {NameHash} from "../src/libraries/NameHash.sol";

/// @dev An ERC-1271 smart account that accepts signatures from one key.
contract SmartAccount {
    address immutable signer;

    constructor(address s) {
        signer = s;
    }

    function isValidSignature(bytes32 hash, bytes calldata sig) external view returns (bytes4) {
        (bytes32 r, bytes32 s) = abi.decode(sig[:64], (bytes32, bytes32));
        address got = ecrecover(hash, uint8(sig[64]), r, s);
        return got == signer ? bytes4(0x1626ba7e) : bytes4(0xffffffff);
    }
}

contract AgentRegistrarTest is Test {
    uint256 constant HEDERA_TESTNET_COIN = 0x80000000 | 296;
    string constant PARENT = "perp2ai.eth";

    AgentRegistrar reg;
    bytes32 parent;
    uint256 agentKey = 0xA6E47;
    address agent;
    address relayer = makeAddr("relayer");
    address payTo = makeAddr("payTo");

    function setUp() public {
        parent = NameHash.namehash(PARENT);
        AgentRegistrar.Text[] memory parentTexts = new AgentRegistrar.Text[](1);
        parentTexts[0] = AgentRegistrar.Text("url", "https://perp2ai.example");
        reg = new AgentRegistrar(parent, PARENT, HEDERA_TESTNET_COIN, parentTexts);
        agent = vm.addr(agentKey);
    }

    function _texts() internal pure returns (AgentRegistrar.Text[] memory t) {
        t = new AgentRegistrar.Text[](2);
        t[0] = AgentRegistrar.Text("perp2ai.service", "https://agent.example/v1/run");
        t[1] = AgentRegistrar.Text("description", "Deep research reports");
    }

    function _sign(uint256 key, string memory label, address owner, address addr, AgentRegistrar.Text[] memory texts, uint256 deadline)
        internal
        view
        returns (bytes memory)
    {
        bytes32[] memory hs = new bytes32[](texts.length);
        for (uint256 i; i < texts.length; i++) {
            hs[i] = keccak256(abi.encode(reg.TEXT_TYPEHASH(), keccak256(bytes(texts[i].key)), keccak256(bytes(texts[i].value))));
        }
        bytes32 structHash = keccak256(
            abi.encode(
                reg.REGISTER_TYPEHASH(),
                keccak256(bytes(label)),
                owner,
                addr,
                keccak256(abi.encodePacked(hs)),
                reg.nonces(owner),
                deadline
            )
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", reg.domainSeparator(), structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, digest);
        return abi.encodePacked(r, s, v);
    }

    function test_signedTextUpdateAuthenticatesCurrentOwnerAndConsumesNonce() public {
        vm.prank(agent);
        bytes32 node = reg.register("research", agent, _texts());
        AgentRegistrar.Text[] memory texts = new AgentRegistrar.Text[](1);
        texts[0] = AgentRegistrar.Text("agent-registration[registry][7]", "1");
        uint256 deadline = block.timestamp + 100;
        bytes32 textHash = keccak256(abi.encode(reg.TEXT_TYPEHASH(), keccak256(bytes(texts[0].key)), keccak256("1")));
        bytes32 inner = keccak256(abi.encode(reg.UPDATE_TYPEHASH(), node, agent, keccak256(abi.encodePacked(textHash)), 0, deadline));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(agentKey, keccak256(abi.encodePacked(hex"1901", reg.domainSeparator(), inner)));
        bytes memory sig = abi.encodePacked(r, s, v);
        texts[0].value = "2";
        vm.expectRevert(AgentRegistrar.BadSignature.selector);
        reg.setTextsFor(node, agent, texts, deadline, sig);
        texts[0].value = "1";
        vm.prank(relayer);
        reg.setTextsFor(node, agent, texts, deadline, sig);
        assertEq(reg.text(node, texts[0].key), "1");
        vm.expectRevert(AgentRegistrar.BadSignature.selector);
        reg.setTextsFor(node, agent, texts, deadline, sig);
        vm.prank(agent);
        reg.transfer(node, relayer);
        vm.expectRevert(AgentRegistrar.NotAuthorised.selector);
        reg.setTextsFor(node, agent, texts, deadline, sig);
    }

    function test_register_setsRecordsForTheAgent() public {
        vm.prank(agent);
        bytes32 node = reg.register("research", payTo, _texts());

        assertEq(node, NameHash.namehash("research.perp2ai.eth"));
        assertEq(reg.ownerOf(node), agent, "agent owns the name");
        assertEq(reg.labelOf(node), "research");
        assertEq(reg.addr(node), payTo);
        assertEq(reg.addr(node, HEDERA_TESTNET_COIN), abi.encodePacked(payTo), "ENSIP-11 payment address");
        assertEq(reg.text(node, "perp2ai.service"), "https://agent.example/v1/run");
        assertEq(reg.text(node, "description"), "Deep research reports");
        assertEq(reg.text(parent, "url"), "https://perp2ai.example", "parent records fixed at deployment");

        // the agent edits its own records; nobody else can
        vm.prank(agent);
        reg.setText(node, "description", "v2");
        assertEq(reg.text(node, "description"), "v2");
        vm.prank(relayer);
        vm.expectRevert(AgentRegistrar.NotAuthorised.selector);
        reg.setText(node, "description", "hijack");
    }

    /// @dev What a universal resolver does for research.perp2ai.eth once the parent's resolver is the
    ///      registrar: ENSIP-10 resolve() with the standard calls for the full name's node.
    function test_resolve_wildcardForUniversalResolvers() public {
        vm.prank(agent);
        bytes32 node = reg.register("research", payTo, _texts());

        assertTrue(reg.supportsInterface(0x9061b923), "IExtendedResolver");
        assertTrue(reg.supportsInterface(0x01ffc9a7), "ERC-165");
        bytes memory dnsName = hex"0872657365617263680770657270326169036574680000";

        bytes memory r = reg.resolve(dnsName, abi.encodeWithSelector(0x3b3b57de, node));
        assertEq(abi.decode(r, (address)), payTo);
        r = reg.resolve(dnsName, abi.encodeWithSelector(0xf1cb7e06, node, HEDERA_TESTNET_COIN));
        assertEq(abi.decode(r, (bytes)), abi.encodePacked(payTo));
        r = reg.resolve(dnsName, abi.encodeWithSelector(0x59d1d43c, node, "perp2ai.service"));
        assertEq(abi.decode(r, (string)), "https://agent.example/v1/run");

        // an unknown name resolves to empty records, an unknown profile reverts as ENSIP-10 expects
        r = reg.resolve(dnsName, abi.encodeWithSelector(0x3b3b57de, NameHash.namehash("nobody.perp2ai.eth")));
        assertEq(abi.decode(r, (address)), address(0));
        vm.expectRevert(abi.encodeWithSelector(AgentRegistrar.UnsupportedResolverProfile.selector, bytes4(0xbc1c58d1)));
        reg.resolve(dnsName, abi.encodeWithSelector(0xbc1c58d1, node));
    }

    function test_delegateWritesRecordsButCannotTransfer() public {
        vm.prank(agent);
        bytes32 node = reg.register("research", payTo, _texts());
        vm.prank(agent);
        reg.approve(node, relayer, true);

        vm.prank(relayer);
        reg.setText(node, "perp2ai.index", "462857142");
        assertEq(reg.text(node, "perp2ai.index"), "462857142");

        vm.prank(relayer);
        vm.expectRevert(AgentRegistrar.NotAuthorised.selector);
        reg.transfer(node, relayer);

        vm.prank(agent);
        reg.approve(node, relayer, false);
        vm.prank(relayer);
        vm.expectRevert(AgentRegistrar.NotAuthorised.selector);
        reg.setText(node, "perp2ai.index", "0");
    }

    function test_transfer() public {
        vm.prank(agent);
        bytes32 node = reg.register("research", payTo, _texts());
        vm.prank(agent);
        reg.transfer(node, relayer);
        assertEq(reg.ownerOf(node), relayer);
        vm.prank(agent);
        vm.expectRevert(AgentRegistrar.NotAuthorised.selector);
        reg.setText(node, "description", "old owner");
    }

    function test_register_firstComeFirstServed() public {
        vm.prank(agent);
        reg.register("research", payTo, _texts());
        assertFalse(reg.available("research"));
        vm.prank(relayer);
        vm.expectRevert(AgentRegistrar.Unavailable.selector);
        reg.register("research", relayer, _texts());
    }

    function test_validLabel() public view {
        assertTrue(reg.validLabel("abc"));
        assertTrue(reg.validLabel("agent-007"));
        assertFalse(reg.validLabel("ab"), "too short");
        assertFalse(reg.validLabel("-abc"));
        assertFalse(reg.validLabel("abc-"));
        assertFalse(reg.validLabel("xn--abc"), "hyphens at 3 and 4");
        assertFalse(reg.validLabel("Agent"), "uppercase is not normalised");
        assertFalse(reg.validLabel("a.b.c"));
        assertFalse(reg.validLabel(unicode"café"));
    }

    function test_registerFor_relayedSignature() public {
        AgentRegistrar.Text[] memory t = _texts();
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _sign(agentKey, "summarizer", agent, payTo, t, deadline);

        vm.prank(relayer);
        bytes32 node = reg.registerFor("summarizer", agent, payTo, t, deadline, sig);
        assertEq(reg.ownerOf(node), agent, "the signer owns it, not the relayer");
        assertEq(reg.addr(node), payTo);
        assertEq(reg.nonces(agent), 1);
    }

    function test_registerFor_rejectsReplayTamperingAndExpiry() public {
        AgentRegistrar.Text[] memory t = _texts();
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _sign(agentKey, "summarizer", agent, payTo, t, deadline);

        // a relayer cannot change the payment address it was asked to set
        vm.expectRevert(AgentRegistrar.BadSignature.selector);
        reg.registerFor("summarizer", agent, relayer, t, deadline, sig);

        // or the records
        t[0].value = "https://evil.example";
        vm.expectRevert(AgentRegistrar.BadSignature.selector);
        reg.registerFor("summarizer", agent, payTo, t, deadline, sig);
        t = _texts();

        reg.registerFor("summarizer", agent, payTo, t, deadline, sig);
        // replay of the same signature fails on the nonce
        vm.expectRevert(AgentRegistrar.BadSignature.selector);
        reg.registerFor("summarizer-2", agent, payTo, t, deadline, sig);

        bytes memory late = _sign(agentKey, "late", agent, payTo, t, block.timestamp + 10);
        vm.warp(block.timestamp + 11);
        vm.expectRevert(AgentRegistrar.Expired.selector);
        reg.registerFor("late", agent, payTo, t, block.timestamp - 1, late);
    }

    function test_registerFor_smartAccountAgent() public {
        SmartAccount account = new SmartAccount(agent);
        AgentRegistrar.Text[] memory t = _texts();
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _sign(agentKey, "vault-agent", address(account), payTo, t, deadline);
        bytes32 node = reg.registerFor("vault-agent", address(account), payTo, t, deadline, sig);
        assertEq(reg.ownerOf(node), address(account));
    }

    function test_register_rejectsTooManyRecords() public {
        AgentRegistrar.Text[] memory t = new AgentRegistrar.Text[](13);
        for (uint256 i; i < 13; i++) t[i] = AgentRegistrar.Text("k", "v");
        vm.expectRevert(AgentRegistrar.TooManyRecords.selector);
        reg.register("spam", payTo, t);
    }
}
