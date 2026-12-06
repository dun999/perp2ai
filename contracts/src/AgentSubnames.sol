// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import {NameHash} from "./libraries/NameHash.sol";

/// @dev The parts of ENSv2 this registrar uses (ensdomains/contracts-v2, as deployed on Sepolia).
interface IENSv2Registry {
    function register(string calldata label, address owner, address registry, address resolver, uint256 roleBitmap, uint64 expiry)
        external
        returns (uint256 tokenId);
    function getResolver(string calldata label) external view returns (address);
}

/// @dev The earlier wildcard registrar (AgentRegistrar): names it issued keep resolving through it.
interface ILegacyRegistrar {
    function ownerOf(bytes32 node) external view returns (address);
}

interface IVerifiableFactory {
    function deployProxy(address implementation, uint256 salt, bytes calldata data) external returns (address proxy);
    function predictProxyAddress(address deployer, uint256 salt) external view returns (address);
}

struct Grant {
    address account;
    uint256 roleBitmap;
}

interface IPermissionedResolver {
    function initialize(Grant[] calldata grants, bytes[] calldata calls) external;
    function grantSetterRoles(bytes calldata setter, address account) external returns (bool);
    function grantRootRoles(uint256 roleBitmap, address account) external returns (bool);
    function revokeRootRoles(uint256 roleBitmap, address account) external returns (bool);
    function setText(bytes calldata name, string calldata key, string calldata value) external;
    function setAddress(bytes calldata name, uint256 coinType, bytes calldata addressBytes) external;
    function setData(bytes calldata name, string calldata key, bytes calldata value) external;
    function setContenthash(bytes calldata name, bytes calldata hash) external;
}

/// @title AgentSubnames
/// @notice Permissionless agent names in ENSv2: `<label>.<parent>` is registered in the parent's own
///         subname registry (an ENSv2 UserRegistry), and every agent gets its own PermissionedResolver.
///
///  - The agent's owner holds the name's ERC-1155 token and the registry roles to change its resolver,
///    give it subnames and transfer it.
///  - The owner is the admin of the agent's resolver (Enhanced Access Control). It can let another
///    account write chosen records only: Perp2AI's relayer can be allowed to write `perp2ai.index`
///    and `perp2ai.mark` on a sponsored market's name and nothing else.
///  - Records (ENSIP-5 texts, ENSIP-9/11 addresses, ENSIP-24 data such as ENSIP-26 agent endpoints,
///    ENSIP-31 payment preferences and ENSIP-28 owned accounts) are written in the same transaction.
///  - `registerFor`: the owner signs an EIP-712 request and anyone submits it, so an agent with no ETH
///    still gets a name.
///
///  A label already issued by the earlier wildcard registrar can only be claimed here by its owner
///  there, which moves that name to ENSv2; nobody else can take it over.
///
///  The parent's owner sets this contract up once: deploy the UserRegistry, grant this contract
///  ROLE_REGISTRAR on it, and point the parent's subregistry at it. This contract keeps no roles on
///  the names or resolvers it creates.
contract AgentSubnames is EIP712 {
    // ENSv2 registry roles (RegistryRolesLib); an admin role is the role shifted left by 128
    uint256 private constant ROLE_SET_SUBREGISTRY = 1 << 20;
    uint256 private constant ROLE_SET_RESOLVER = 1 << 24;
    uint256 private constant ROLE_CAN_TRANSFER = 1 << 28;
    uint256 private constant OWNER_REGISTRY_ROLES = ROLE_SET_SUBREGISTRY | (ROLE_SET_SUBREGISTRY << 128)
        | ROLE_SET_RESOLVER | (ROLE_SET_RESOLVER << 128) | ROLE_CAN_TRANSFER | (ROLE_CAN_TRANSFER << 128);

    // PermissionedResolver roles (PermissionedResolverLib)
    uint256 private constant RESOLVER_ROLES = (1 << 0) | (1 << 4) | (1 << 8) | (1 << 12) | (1 << 16) | (1 << 20)
        | (1 << 24) | (1 << 28) | (1 << 124);
    uint256 private constant RESOLVER_ADMIN = RESOLVER_ROLES | (RESOLVER_ROLES << 128);

    bytes4 private constant SET_TEXT = IPermissionedResolver.setText.selector;
    bytes4 private constant SET_ADDRESS = IPermissionedResolver.setAddress.selector;
    bytes4 private constant SET_DATA = IPermissionedResolver.setData.selector;
    bytes4 private constant SET_CONTENTHASH = IPermissionedResolver.setContenthash.selector;

    bytes32 public constant REGISTER_TYPEHASH = keccak256(
        "Register(string label,address owner,bytes32 records,address delegate,bytes32 delegateKeys,uint256 nonce,uint256 deadline)"
    );
    uint256 public constant MAX_RECORDS = 24;
    uint256 public constant MAX_DELEGATE_KEYS = 8;

    IENSv2Registry public immutable registry;
    IVerifiableFactory public immutable factory;
    address public immutable resolverImplementation;
    ILegacyRegistrar public immutable legacy;
    bytes32 public immutable parentNode;
    /// @notice DNS wire format of the parent, e.g. 0x07 "perp2ai" 0x03 "eth" 0x00
    bytes public parentDns;
    string public parentName;
    mapping(address => uint256) public nonces;

    event AgentRegistered(string label, address indexed owner, address resolver, address indexed delegate, address indexed submitter);

    error InvalidLabel();
    error Unavailable();
    error ZeroOwner();
    error Expired();
    error BadSignature();
    error TooManyRecords();
    error RecordNotAllowed(uint256 index);
    error LegacyOwnerOnly(address legacyOwner);

    constructor(
        IENSv2Registry registry_,
        IVerifiableFactory factory_,
        address resolverImplementation_,
        string memory parentName_,
        ILegacyRegistrar legacy_
    ) EIP712("Perp2AI Agent Subnames", "1") {
        registry = registry_;
        factory = factory_;
        resolverImplementation = resolverImplementation_;
        legacy = legacy_;
        parentNode = NameHash.namehash(parentName_);
        parentName = parentName_;
        parentDns = _dns(parentName_);
    }

    /// @notice Claims `<label>.<parent>` for the caller.
    /// @param records resolver setter calls (setText, setAddress, setData, setContenthash) for the new name
    /// @param delegate an account allowed to write only `delegateKeys` text records (zero for none)
    function register(string calldata label, bytes[] calldata records, address delegate, string[] calldata delegateKeys)
        external
        returns (address resolver)
    {
        return _register(label, msg.sender, records, delegate, delegateKeys);
    }

    /// @notice Claims `<label>.<parent>` for `owner`, who signed the request. Anyone may submit it.
    function registerFor(
        string calldata label,
        address owner,
        bytes[] calldata records,
        address delegate,
        string[] calldata delegateKeys,
        uint256 deadline,
        bytes calldata signature
    ) external returns (address resolver) {
        if (block.timestamp > deadline) revert Expired();
        bytes32 digest = _hashTypedDataV4(
            keccak256(
                abi.encode(
                    REGISTER_TYPEHASH,
                    keccak256(bytes(label)),
                    owner,
                    hashRecords(records),
                    delegate,
                    hashKeys(delegateKeys),
                    nonces[owner]++,
                    deadline
                )
            )
        );
        if (!SignatureChecker.isValidSignatureNow(owner, digest, signature)) revert BadSignature();
        return _register(label, owner, records, delegate, delegateKeys);
    }

    function hashRecords(bytes[] calldata records) public pure returns (bytes32) {
        bytes32[] memory h = new bytes32[](records.length);
        for (uint256 i; i < records.length; i++) {
            h[i] = keccak256(records[i]);
        }
        return keccak256(abi.encodePacked(h));
    }

    function hashKeys(string[] calldata keys) public pure returns (bytes32) {
        bytes32[] memory h = new bytes32[](keys.length);
        for (uint256 i; i < keys.length; i++) {
            h[i] = keccak256(bytes(keys[i]));
        }
        return keccak256(abi.encodePacked(h));
    }

    /// @notice DNS wire format of `<label>.<parent>`, the name argument of the resolver's setters.
    function dnsName(string calldata label) public view returns (bytes memory) {
        return abi.encodePacked(uint8(bytes(label).length), label, parentDns);
    }

    /// @notice Where the resolver for `label` is (or will be) deployed.
    function resolverAddress(string calldata label) external view returns (address) {
        return factory.predictProxyAddress(address(this), uint256(keccak256(bytes(label))));
    }

    /// @notice True when anyone may claim `label`; a label from the earlier registrar is open to its owner only.
    function available(string calldata label) external view returns (bool) {
        return validLabel(label) && registry.getResolver(label) == address(0) && legacyOwner(label) == address(0);
    }

    /// @notice Owner of `label` in the earlier wildcard registrar, or zero.
    function legacyOwner(string calldata label) public view returns (address) {
        if (address(legacy) == address(0)) return address(0);
        return legacy.ownerOf(keccak256(abi.encodePacked(parentNode, keccak256(bytes(label)))));
    }

    /// @notice 3 to 63 characters of a-z, 0-9 and hyphens, no hyphen at either end or in positions 3
    ///         and 4 together (ENSIP-15). Labels that pass are already normalised.
    function validLabel(string calldata label) public pure returns (bool) {
        bytes calldata b = bytes(label);
        if (b.length < 3 || b.length > 63) return false;
        if (b[0] == "-" || b[b.length - 1] == "-") return false;
        if (b[2] == "-" && b[3] == "-") return false;
        for (uint256 i; i < b.length; i++) {
            bytes1 c = b[i];
            if (!((c >= "a" && c <= "z") || (c >= "0" && c <= "9") || c == "-")) return false;
        }
        return true;
    }

    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    // ----------------------------------------------------------------------------------- internals

    function _register(
        string calldata label,
        address owner,
        bytes[] calldata records,
        address delegate,
        string[] calldata delegateKeys
    ) internal returns (address resolver) {
        if (!validLabel(label)) revert InvalidLabel();
        if (owner == address(0)) revert ZeroOwner();
        if (records.length > MAX_RECORDS || delegateKeys.length > MAX_DELEGATE_KEYS) revert TooManyRecords();
        if (registry.getResolver(label) != address(0)) revert Unavailable();
        address prior = legacyOwner(label);
        if (prior != address(0) && prior != owner) revert LegacyOwnerOnly(prior);
        for (uint256 i; i < records.length; i++) {
            bytes4 sel = bytes4(records[i][:4]);
            if (sel != SET_TEXT && sel != SET_ADDRESS && sel != SET_DATA && sel != SET_CONTENTHASH) revert RecordNotAllowed(i);
        }

        // the agent's own resolver, with its records written during initialization
        Grant[] memory grants = new Grant[](1);
        grants[0] = Grant(address(this), RESOLVER_ADMIN);
        resolver = factory.deployProxy(
            resolverImplementation,
            uint256(keccak256(bytes(label))),
            abi.encodeCall(IPermissionedResolver.initialize, (grants, records))
        );
        IPermissionedResolver r = IPermissionedResolver(resolver);
        if (delegate != address(0)) {
            bytes memory name = dnsName(label);
            for (uint256 i; i < delegateKeys.length; i++) {
                r.grantSetterRoles(abi.encodeCall(IPermissionedResolver.setText, (name, delegateKeys[i], "")), delegate);
            }
        }
        r.grantRootRoles(RESOLVER_ADMIN, owner);
        r.revokeRootRoles(RESOLVER_ADMIN, address(this));

        registry.register(label, owner, address(0), resolver, OWNER_REGISTRY_ROLES, type(uint64).max);
        emit AgentRegistered(label, owner, resolver, delegate, msg.sender);
    }

    function _dns(string memory name) internal pure returns (bytes memory out) {
        bytes memory b = bytes(name);
        uint256 start;
        for (uint256 i; i <= b.length; i++) {
            if (i == b.length || b[i] == ".") {
                bytes memory part = new bytes(i - start);
                for (uint256 j; j < part.length; j++) {
                    part[j] = b[start + j];
                }
                out = abi.encodePacked(out, uint8(part.length), part);
                start = i + 1;
            }
        }
        out = abi.encodePacked(out, uint8(0));
    }
}
