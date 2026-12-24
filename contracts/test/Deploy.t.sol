// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {Deploy} from "../script/Deploy.s.sol";

/// The deploy script stops before it sends anything when the setup would be unsafe.
contract DeployTest is Test {
    Deploy script;

    function setUp() public {
        script = new Deploy();
        vm.chainId(84532);
    }

    function test_refusesAnyChainButBaseSepolia() public {
        vm.chainId(8453);
        vm.expectRevert("Deploy: Base Sepolia only (AGENT.md N8)");
        script.deployFor(address(1));
    }

    function test_refusesTheZeroAddressAsAttester() public {
        vm.expectRevert("Deploy: ATTESTER_ADDRESS is the zero address");
        script.deployFor(address(0));
    }

    function test_refusesOneKeyForOwnerAndAttester() public {
        vm.expectRevert("Deploy: use a different key for the owner and the attester");
        script.deployFor(address(this)); // the caller is the owner
    }
}
