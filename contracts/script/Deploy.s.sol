// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {VigiliaLedger} from "../src/VigiliaLedger.sol";

/// Deploys VigiliaLedger and allows one attester.
///
///   ATTESTER_ADDRESS=0x... forge script script/Deploy.s.sol \
///     --rpc-url base_sepolia --account <keystore> --broadcast --verify
///
/// Base Sepolia only until Val says otherwise (AGENT.md N8).
contract Deploy is Script {
    function run() external returns (VigiliaLedger ledger) {
        require(block.chainid == 84532, "Deploy: Base Sepolia only (AGENT.md N8)");
        address attester = vm.envAddress("ATTESTER_ADDRESS");

        vm.startBroadcast();
        ledger = new VigiliaLedger(msg.sender);
        ledger.setAttester(attester, true);
        vm.stopBroadcast();

        console2.log("VigiliaLedger:", address(ledger));
        console2.log("owner:", msg.sender);
        console2.log("attester:", attester);
    }
}
