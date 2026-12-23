// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {VigiliaLedger} from "../src/VigiliaLedger.sol";

/// Deploys VigiliaLedger and allows one attester. The owner key signs this deploy and then stays
/// offline; the attester key is a different one and lives on the API's server. Were they the same,
/// whoever took the server's key could not be locked out again.
///
///   ATTESTER_ADDRESS=0x... forge script script/Deploy.s.sol \
///     --rpc-url base_sepolia --account <keystore> --broadcast --verify
///
/// Base Sepolia only until Val says otherwise (AGENT.md N8).
contract Deploy is Script {
    function run() external returns (VigiliaLedger ledger) {
        return _deploy(vm.envAddress("ATTESTER_ADDRESS"));
    }

    /// The same, with the attester given directly (used by the tests).
    function deployFor(address attester) external returns (VigiliaLedger ledger) {
        return _deploy(attester);
    }

    function _deploy(address attester) private returns (VigiliaLedger ledger) {
        require(block.chainid == 84532, "Deploy: Base Sepolia only (AGENT.md N8)");
        require(attester != address(0), "Deploy: ATTESTER_ADDRESS is the zero address");
        require(attester != msg.sender, "Deploy: use a different key for the owner and the attester");

        vm.startBroadcast();
        ledger = new VigiliaLedger(msg.sender);
        ledger.setAttester(attester, true);
        vm.stopBroadcast();

        console2.log("VigiliaLedger:", address(ledger));
        console2.log("owner:", msg.sender);
        console2.log("attester:", attester);
    }
}
