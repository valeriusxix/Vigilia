// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, Vm} from "forge-std/Test.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {VigiliaLedger} from "../src/VigiliaLedger.sol";

contract VigiliaLedgerTest is Test {
    VigiliaLedger ledger;
    address owner = makeAddr("owner");
    address attester = makeAddr("attester");
    address stranger = makeAddr("stranger");
    address token = makeAddr("nvda-b20");

    event Attested(
        bytes32 indexed requestId,
        address indexed token,
        bytes32 responseHash,
        uint64 feedUpdatedAt,
        int256 feedAnswer,
        VigiliaLedger.FeedStatus status,
        VigiliaLedger.RiskBand band,
        uint8 route,
        uint64 attestedAt
    );
    event AttesterSet(address indexed attester, bool allowed);

    function setUp() public {
        ledger = new VigiliaLedger(owner);
        vm.prank(owner);
        ledger.setAttester(attester, true);
        vm.warp(1_765_530_843); // 2025-12-12-ish, any fixed time
    }

    function _item(uint256 i) internal view returns (VigiliaLedger.Attestation memory) {
        return VigiliaLedger.Attestation({
            requestId: keccak256(abi.encodePacked("request-", i)),
            responseHash: keccak256(abi.encodePacked("response-", i)),
            token: token,
            feedUpdatedAt: 1_765_500_011,
            feedAnswer: 18_452_000_000,
            status: VigiliaLedger.FeedStatus.FROZEN,
            band: VigiliaLedger.RiskBand.MODERATE,
            route: 2
        });
    }

    function test_onlyAttesterCanAttest() public {
        vm.prank(stranger);
        vm.expectRevert(VigiliaLedger.NotAttester.selector);
        ledger.attest(_item(1));

        vm.prank(owner); // the owner is not automatically an attester
        vm.expectRevert(VigiliaLedger.NotAttester.selector);
        ledger.attest(_item(1));
    }

    function test_ownerAddsAndRemovesAttesters() public {
        vm.expectEmit(true, false, false, true);
        emit AttesterSet(stranger, true);
        vm.prank(owner);
        ledger.setAttester(stranger, true);
        assertTrue(ledger.isAttester(stranger));

        vm.prank(stranger);
        ledger.attest(_item(1));

        vm.prank(owner);
        ledger.setAttester(stranger, false);
        assertFalse(ledger.isAttester(stranger));

        vm.prank(stranger);
        vm.expectRevert(VigiliaLedger.NotAttester.selector);
        ledger.attest(_item(2));
    }

    function test_nonOwnerCannotSetAttester() public {
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        ledger.setAttester(stranger, true);
    }

    function test_duplicateRequestIdReverts() public {
        VigiliaLedger.Attestation memory a = _item(1);
        vm.startPrank(attester);
        ledger.attest(a);
        vm.expectRevert(abi.encodeWithSelector(VigiliaLedger.AlreadyAttested.selector, a.requestId));
        ledger.attest(a);
        vm.stopPrank();
    }

    function test_eventFieldsMatchInputExactly() public {
        VigiliaLedger.Attestation memory a = _item(7);
        vm.expectEmit(true, true, false, true, address(ledger));
        emit Attested(
            a.requestId, a.token, a.responseHash, a.feedUpdatedAt, a.feedAnswer, a.status, a.band, a.route, uint64(block.timestamp)
        );
        vm.prank(attester);
        ledger.attest(a);
    }

    function test_attestedAtReturnsBlockTimestamp() public {
        VigiliaLedger.Attestation memory a = _item(3);
        assertEq(ledger.attestedAt(a.requestId), 0);
        vm.prank(attester);
        ledger.attest(a);
        assertEq(ledger.attestedAt(a.requestId), uint64(block.timestamp));
    }

    function test_batchOf50EmitsFiftyEvents() public {
        VigiliaLedger.Attestation[] memory items = new VigiliaLedger.Attestation[](50);
        for (uint256 i; i < 50; ++i) items[i] = _item(i);

        vm.recordLogs();
        vm.prank(attester);
        ledger.attestBatch(items);
        Vm.Log[] memory logs = vm.getRecordedLogs();

        assertEq(logs.length, 50);
        for (uint256 i; i < 50; ++i) {
            assertEq(logs[i].topics[1], items[i].requestId);
            assertEq(ledger.attestedAt(items[i].requestId), uint64(block.timestamp));
        }
    }

    function test_emptyBatchReverts() public {
        VigiliaLedger.Attestation[] memory items = new VigiliaLedger.Attestation[](0);
        vm.prank(attester);
        vm.expectRevert(VigiliaLedger.EmptyBatch.selector);
        ledger.attestBatch(items);
    }

    function test_batchOver50Reverts() public {
        VigiliaLedger.Attestation[] memory items = new VigiliaLedger.Attestation[](51);
        for (uint256 i; i < 51; ++i) items[i] = _item(i);
        vm.prank(attester);
        vm.expectRevert(abi.encodeWithSelector(VigiliaLedger.BatchTooLarge.selector, 51));
        ledger.attestBatch(items);
    }

    function test_duplicateInsideBatchRevertsWholeBatch() public {
        VigiliaLedger.Attestation[] memory items = new VigiliaLedger.Attestation[](2);
        items[0] = _item(1);
        items[1] = _item(1);
        vm.prank(attester);
        vm.expectRevert(abi.encodeWithSelector(VigiliaLedger.AlreadyAttested.selector, items[0].requestId));
        ledger.attestBatch(items);
        assertEq(ledger.attestedAt(items[0].requestId), 0);
    }

    function test_ownershipTransferIsTwoStep() public {
        address next = makeAddr("next-owner");
        vm.prank(owner);
        ledger.transferOwnership(next);
        assertEq(ledger.owner(), owner);
        assertEq(ledger.pendingOwner(), next);

        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        ledger.acceptOwnership();

        vm.prank(next);
        ledger.acceptOwnership();
        assertEq(ledger.owner(), next);
    }

    function test_rejectsPlainEther() public {
        vm.deal(stranger, 1 ether);
        vm.prank(stranger);
        (bool ok,) = address(ledger).call{value: 1 wei}("");
        assertFalse(ok);
    }

    function test_rejectsZeroRequestId() public {
        VigiliaLedger.Attestation memory a = _item(1);
        a.requestId = bytes32(0);
        vm.prank(attester);
        vm.expectRevert(VigiliaLedger.ZeroRequestId.selector);
        ledger.attest(a);
    }

    function test_rejectsZeroToken() public {
        VigiliaLedger.Attestation memory a = _item(1);
        a.token = address(0);
        vm.prank(attester);
        vm.expectRevert(VigiliaLedger.ZeroToken.selector);
        ledger.attest(a);
    }

    function test_rejectsUnknownRoute() public {
        VigiliaLedger.Attestation memory a = _item(1);
        a.route = 0;
        vm.startPrank(attester);
        vm.expectRevert(abi.encodeWithSelector(VigiliaLedger.InvalidRoute.selector, uint8(0)));
        ledger.attest(a);
        a.route = 5;
        vm.expectRevert(abi.encodeWithSelector(VigiliaLedger.InvalidRoute.selector, uint8(5)));
        ledger.attest(a);
        a.route = 4;
        ledger.attest(a);
        vm.stopPrank();
    }

    function test_renounceOwnershipIsDisabled() public {
        vm.prank(owner);
        vm.expectRevert(VigiliaLedger.RenounceDisabled.selector);
        ledger.renounceOwnership();
        assertEq(ledger.owner(), owner);

        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        ledger.renounceOwnership();
    }

    function testFuzz_attestAnyRequestOnce(bytes32 requestId, bytes32 responseHash, int256 answer) public {
        vm.assume(requestId != bytes32(0));
        VigiliaLedger.Attestation memory a = _item(0);
        a.requestId = requestId;
        a.responseHash = responseHash;
        a.feedAnswer = answer;
        vm.startPrank(attester);
        ledger.attest(a);
        assertEq(ledger.attestedAt(requestId), uint64(block.timestamp));
        vm.expectRevert(abi.encodeWithSelector(VigiliaLedger.AlreadyAttested.selector, requestId));
        ledger.attest(a);
        vm.stopPrank();
    }
}
