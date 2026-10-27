import Foundation
import XCTest
@testable import CampusOSAXProtocol

final class ProtocolTests: XCTestCase {
    private func message(_ body: String) -> SyntheticAXNode {
        SyntheticAXNode(role: "message", children: [SyntheticAXNode(role: "text", text: body)])
    }

    private func fixture(messages: [SyntheticAXNode], sessionID: String = "fixture-session") -> SyntheticAXFixture {
        SyntheticAXFixture(
            app: .dingtalk,
            sessionID: sessionID,
            root: SyntheticAXNode(role: "window", children: [
                SyntheticAXNode(role: "conversation", children: messages),
            ])
        )
    }

    private func capture(
        _ fixture: SyntheticAXFixture,
        expectedSessionID: String = "fixture-session",
        permissionGranted: @escaping () -> Bool = { true },
        currentSessionID: @escaping () -> String? = { "fixture-session" },
        limits: SyntheticAXCaptureLimits = SyntheticAXCaptureLimits(),
        now: @escaping () -> UInt64 = { 1 }
    ) throws -> SyntheticAXCaptureResult {
        try SyntheticAXCapture.capture(
            fixture,
            expectedSessionID: expectedSessionID,
            permissionGranted: permissionGranted,
            currentSessionID: currentSessionID,
            limits: limits,
            now: now
        )
    }

    func testStatusAndStopHaveFixedResponsesWithoutAccessibilityProbe() throws {
        let status = try AXProtocol.parse(Data(#"{"protocolVersion":1,"command":"status"}"#.utf8))
        let statusResponse = AXProtocol.response(for: status)
        XCTAssertEqual(statusResponse.permission, "not_requested")
        XCTAssertEqual(statusResponse.profiles?.count, AXApp.allCases.count)
        XCTAssertTrue(statusResponse.profiles?.allSatisfy { $0.state == "unsupported" } == true)

        let stop = try AXProtocol.parse(Data(#"{"protocolVersion":1,"command":"stop"}"#.utf8))
        XCTAssertTrue(AXProtocol.response(for: stop).ok)
    }

    func testCaptureAndWatchTruthfullyFallBackToC0WithoutConfiguredProfile() throws {
        for command in ["capture-visible", "watch-current"] {
            let scope = command == "capture-visible" ? ",\"scope\":{\"conversationTitle\":\"课程群\",\"maximumMessages\":30}" : ""
            let request = try AXProtocol.parse(Data("{\"protocolVersion\":1,\"command\":\"\(command)\",\"app\":\"dingtalk\"\(scope)}".utf8))
            let response = AXProtocol.response(for: request, requestID: "req-1")
            XCTAssertFalse(response.ok)
            XCTAssertEqual(response.code, command == "capture-visible" ? "PROFILE_UNVERIFIED" : "UNSUPPORTED_OBSERVATION")
            XCTAssertEqual(response.fallback, "C0")
            XCTAssertEqual(response.requestID, "req-1")
            if command == "capture-visible" {
                XCTAssertEqual(response.app, "dingtalk")
                XCTAssertEqual(response.conversationTitle, "课程群")
                XCTAssertEqual(response.coverage, "unavailable")
            }
        }
    }

    func testRejectsUnknownKeysAndMalformedOrUnboundedRequests() {
        XCTAssertThrowsError(try AXProtocol.parse(Data(#"{"protocolVersion":1,"command":"status","pid":123}"#.utf8))) {
            XCTAssertEqual($0 as? AXProtocolError, .unexpectedField)
        }
        XCTAssertThrowsError(try AXProtocol.parse(Data(repeating: 0x20, count: AXProtocol.maximumRequestBytes + 1))) {
            XCTAssertEqual($0 as? AXProtocolError, .requestTooLarge)
        }
        XCTAssertThrowsError(try AXProtocol.parse(Data("{bad".utf8))) {
            XCTAssertEqual($0 as? AXProtocolError, .invalidJSON)
        }
    }

    func testRejectsWrongVersionUnknownAppsAndMissingApp() {
        let requests = [
            (#"{"protocolVersion":2,"command":"status"}"#, AXProtocolError.unsupportedVersion),
            (#"{"protocolVersion":true,"command":"status"}"#, .unsupportedVersion),
            (#"{"protocolVersion":1,"command":"capture-visible","app":"browser"}"#, .unknownApp),
            (#"{"protocolVersion":1,"command":"capture-visible","app":"dingtalk"}"#, .invalidScope),
            (#"{"protocolVersion":1,"command":"capture-visible","app":"dingtalk","scope":{"conversationTitle":"群","maximumMessages":101}}"#, .invalidMessageLimit),
            (#"{"protocolVersion":1,"command":"capture-visible","app":"dingtalk","scope":{"conversationTitle":"群","since":"2026-01-01"}}"#, .invalidScope),
            (#"{"protocolVersion":1,"command":"watch-current"}"#, .missingApp),
            (#"{"protocolVersion":1,"command":"stop","app":"qq"}"#, .appNotAllowedForCommand),
        ]
        for (json, expected) in requests {
            XCTAssertThrowsError(try AXProtocol.parse(Data(json.utf8))) {
                XCTAssertEqual($0 as? AXProtocolError, expected)
            }
        }
    }

    func testResponseIsOneUTF8JsonLine() throws {
        let request = try AXProtocol.parse(Data(#"{"protocolVersion":1,"command":"status","requestID":"x"}"#.utf8))
        let output = try XCTUnwrap(String(data: AXProtocol.encode(AXProtocol.response(for: request, requestID: "x")), encoding: .utf8))
        XCTAssertTrue(output.hasSuffix("\n"))
        XCTAssertEqual(output.filter { $0 == "\n" }.count, 1)
        XCTAssertTrue(output.contains(#""requestID":"x""#))
    }

    func testSyntheticCapturePreservesThirtyPlusLongMultilineAndRepeatedMessages() throws {
        let repeated = "收到"
        let longText = String(repeating: "合成消息内容", count: 4_000)
        var nodes = (0..<36).map { message("fixture-message-\($0)") }
        nodes.insert(message("第一行\n第二行\n第三行"), at: 4)
        nodes.insert(message(longText), at: 9)
        nodes.append(message(repeated))
        nodes.append(message(repeated))

        let result = try capture(fixture(messages: nodes))

        XCTAssertTrue(result.syntheticFixture)
        XCTAssertEqual(result.coverage, "loaded-ui")
        XCTAssertEqual(result.messages.count, 40)
        XCTAssertEqual(result.messages[4].body, "第一行\n第二行\n第三行")
        XCTAssertEqual(result.messages[9].body, longText)
        XCTAssertEqual(Array(result.messages.suffix(2)).map(\.body), [repeated, repeated])
    }

    func testSyntheticCaptureEnforcesNodeDepthMessageAndOutputBounds() {
        let basic = fixture(messages: [message("one"), message("two")])
        XCTAssertThrowsError(try capture(basic, limits: .init(maximumNodes: 2))) {
            XCTAssertEqual($0 as? SyntheticAXCaptureError, .nodeLimitExceeded)
        }
        XCTAssertThrowsError(try capture(basic, limits: .init(maximumDepth: 1))) {
            XCTAssertEqual($0 as? SyntheticAXCaptureError, .depthLimitExceeded)
        }
        XCTAssertThrowsError(try capture(basic, limits: .init(maximumMessages: 1))) {
            XCTAssertEqual($0 as? SyntheticAXCaptureError, .messageLimitExceeded)
        }
        XCTAssertThrowsError(try capture(fixture(messages: [message("超过限制")]), limits: .init(maximumOutputBytes: 2))) {
            XCTAssertEqual($0 as? SyntheticAXCaptureError, .outputLimitExceeded)
        }
        var ticks: UInt64 = 0
        XCTAssertThrowsError(try capture(basic, limits: .init(timeoutNanoseconds: 1), now: {
            ticks += 1
            return ticks
        })) {
            XCTAssertEqual($0 as? SyntheticAXCaptureError, .timedOut)
        }
    }

    func testSyntheticCaptureStopsWhenPermissionIsAbsentOrRevoked() {
        let input = fixture(messages: [message("private fixture text")])
        XCTAssertThrowsError(try capture(input, permissionGranted: { false })) {
            XCTAssertEqual($0 as? SyntheticAXCaptureError, .permissionDenied)
        }

        var checks = 0
        XCTAssertThrowsError(try capture(input, permissionGranted: {
            checks += 1
            return checks < 4
        })) {
            XCTAssertEqual($0 as? SyntheticAXCaptureError, .revoked)
        }
    }

    func testSyntheticCaptureRejectsAmbiguousAndChangedSessions() {
        let input = fixture(messages: [message("fixture")])
        XCTAssertThrowsError(try capture(input, currentSessionID: { nil })) {
            XCTAssertEqual($0 as? SyntheticAXCaptureError, .ambiguousScope)
        }

        var checks = 0
        XCTAssertThrowsError(try capture(input, currentSessionID: {
            checks += 1
            return checks < 4 ? "fixture-session" : "other-session"
        })) {
            XCTAssertEqual($0 as? SyntheticAXCaptureError, .scopeChanged)
        }
    }

    func testSyntheticCaptureRejectsInvalidLimits() {
        XCTAssertThrowsError(try capture(
            fixture(messages: [message("fixture")]),
            limits: .init(maximumNodes: 0)
        )) {
            XCTAssertEqual($0 as? SyntheticAXCaptureError, .invalidLimits)
        }
    }

    private func syntheticProfile(for app: AXApp) throws -> AXApplicationProfile {
        try AXApplicationProfile(
            app: app,
            bundleIdentifier: "fixture.\(app.rawValue)",
            supportedVersions: ["fixture-1"],
            conversationPath: [try AXSelectorStep(role: "AXGroup", identifier: "conversation")],
            messageListPath: [try AXSelectorStep(role: "AXTable", identifier: "messages")],
            messageRole: "AXRow",
            textRoles: ["AXStaticText"]
        )
    }

    private func syntheticProfileTree(title: String = "课程群", bodies: [String] = ["one", "one", "two"]) -> SyntheticProfileNode {
        SyntheticProfileNode(role: "AXWindow", children: [
            SyntheticProfileNode(role: "AXGroup", identifier: "conversation", title: title, children: [
                SyntheticProfileNode(role: "AXTable", identifier: "messages", children: bodies.map { body in
                    SyntheticProfileNode(role: "AXRow", children: [SyntheticProfileNode(role: "AXStaticText", value: body)])
                })
            ])
        ])
    }

    func testVersionedProfileCaptureWorksForSyntheticProfilesForEachAllowlistedApp() throws {
        for app in AXApp.allCases {
            let profile = try syntheticProfile(for: app)
            let result = try AXProfileCapture.capture(root: syntheticProfileTree(), profile: profile,
                bundleIdentifier: "fixture.\(app.rawValue)", version: "fixture-1", conversationTitle: "课程群", maximumMessages: 10)
            XCTAssertEqual(result.coverage, "loaded-ui")
            XCTAssertEqual(result.messages.map(\.text), ["one", "one", "two"])
        }
    }

    func testProfileCaptureRequiresExactVersionAndConversationAndHonorsBounds() throws {
        let profile = try syntheticProfile(for: .dingtalk)
        XCTAssertThrowsError(try AXProfileCapture.capture(root: syntheticProfileTree(), profile: profile,
            bundleIdentifier: profile.bundleIdentifier, version: "fixture-2", conversationTitle: "课程群", maximumMessages: 10)) {
            XCTAssertEqual($0 as? AXProfileError, .unsupportedVersion)
        }
        XCTAssertThrowsError(try AXProfileCapture.capture(root: syntheticProfileTree(), profile: profile,
            bundleIdentifier: profile.bundleIdentifier, version: "fixture-1", conversationTitle: "其他群", maximumMessages: 10)) {
            XCTAssertEqual($0 as? AXProfileError, .scopeMismatch)
        }
        XCTAssertThrowsError(try AXProfileCapture.capture(root: syntheticProfileTree(bodies: ["long"]), profile: profile,
            bundleIdentifier: profile.bundleIdentifier, version: "fixture-1", conversationTitle: "课程群", maximumMessages: 10,
            limits: .init(maximumOutputBytes: 2))) {
            XCTAssertEqual($0 as? AXProfileError, .boundsExceeded)
        }
    }

    func testProbeAndSelectionRequestsRequireOnlyExplicitExactConversationScope() throws {
        for command in ["probe-current", "capture-selection"] {
            let request = try AXProtocol.parse(Data("{\"protocolVersion\":1,\"command\":\"\(command)\",\"app\":\"wechat\",\"scope\":{\"conversationTitle\":\"指定群聊\"}}".utf8))
            XCTAssertEqual(request.conversationTitle, "指定群聊")
            XCTAssertNil(request.maximumMessages)
        }
        for json in [
            #"{"protocolVersion":1,"command":"probe-current","app":"wechat"}"#,
            #"{"protocolVersion":1,"command":"capture-selection","app":"wechat","scope":{"conversationTitle":"群","maximumMessages":20}}"#,
            #"{"protocolVersion":1,"command":"probe-current","app":"wechat","scope":{"conversationTitle":"群","selector":"AXWindow"}}"#,
        ] {
            XCTAssertThrowsError(try AXProtocol.parse(Data(json.utf8)))
        }
    }

    func testMacOSApplicationAllowlistUsesExactBundleIdentifiers() {
        XCTAssertEqual(AXApp.dingtalk.bundleIdentifier, "com.alibaba.DingTalkMac")
        XCTAssertEqual(AXApp.wechat.bundleIdentifier, "com.tencent.xinWeChat")
        XCTAssertEqual(AXApp.qq.bundleIdentifier, "com.tencent.qq")
        XCTAssertEqual(AXApp.lark.bundleIdentifier, "com.bytedance.macos.feishu")
    }

    func testSidebarHeadingCannotAuthorizeSelectionInAnotherFocusedWindow() {
        XCTAssertFalse(AXSelectionScope.matches(focusedWindowTitle: "conversation-B", requestedTitle: "sidebar-A"))
        XCTAssertFalse(AXSelectionScope.matches(focusedWindowTitle: nil, requestedTitle: "sidebar-A"))
        XCTAssertTrue(AXSelectionScope.matches(focusedWindowTitle: "conversation-A", requestedTitle: "conversation-A"))
    }

    func testBackgroundWindowSelectionUsesUniqueExactTitleAndVerifiedAvailability() throws {
        let other = AXWindowMetadata(role: "AXWindow", title: "Other", minimized: false)
        let target = AXWindowMetadata(role: "AXWindow", title: "Target", minimized: false)
        XCTAssertEqual(try AXWindowScope.uniqueIndex(in: [other, target], requestedTitle: "Target"), 1)
        XCTAssertThrowsError(try AXWindowScope.uniqueIndex(in: [other], requestedTitle: "Target")) {
            XCTAssertEqual($0 as? AXProfileError, .selectorMissing)
        }
        XCTAssertThrowsError(try AXWindowScope.uniqueIndex(in: [target, target], requestedTitle: "Target")) {
            XCTAssertEqual($0 as? AXProfileError, .ambiguousSelector)
        }
        let sidebar = AXWindowMetadata(role: "AXHeading", title: "Target", minimized: false)
        XCTAssertThrowsError(try AXWindowScope.uniqueIndex(in: [sidebar, other], requestedTitle: "Target")) {
            XCTAssertEqual($0 as? AXProfileError, .selectorMissing)
        }
        for minimized: Bool? in [true, nil] {
            let unavailable = AXWindowMetadata(role: "AXWindow", title: "Target", minimized: minimized)
            XCTAssertThrowsError(try AXWindowScope.uniqueIndex(in: [unavailable], requestedTitle: "Target")) {
                XCTAssertEqual($0 as? AXProfileError, .windowUnavailable)
            }
            XCTAssertThrowsError(try AXWindowScope.uniqueIndex(in: [target, unavailable], requestedTitle: "Target")) {
                XCTAssertEqual($0 as? AXProfileError, .ambiguousSelector)
            }
        }
        XCTAssertThrowsError(try AXWindowScope.uniqueIndex(in: Array(repeating: other, count: 33), requestedTitle: "Target")) {
            XCTAssertEqual($0 as? AXProfileError, .boundsExceeded)
        }
    }

    func testProbeAndSelectionFallbackResponsesNeverClaimCapture() throws {
        let probe = try AXProtocol.parse(Data(#"{"protocolVersion":1,"command":"probe-current","app":"qq","scope":{"conversationTitle":"群"}}"#.utf8))
        let probeResponse = AXProtocol.response(for: probe)
        XCTAssertFalse(probeResponse.ok)
        XCTAssertEqual(probeResponse.coverage, "unavailable")
        XCTAssertNil(probeResponse.elements)
        XCTAssertNil(probeResponse.selectedText)

        let selection = try AXProtocol.parse(Data(#"{"protocolVersion":1,"command":"capture-selection","app":"qq","scope":{"conversationTitle":"群"}}"#.utf8))
        let selectionResponse = AXProtocol.response(for: selection)
        XCTAssertFalse(selectionResponse.ok)
        XCTAssertNil(selectionResponse.selectedText)
        XCTAssertEqual(selectionResponse.fallback, "C0")
    }

    func testProductionRegistryFailsClosedForEveryAppUntilLiveProfileIsValidated() {
        XCTAssertTrue(AXProfileRegistry.profiles.isEmpty)
        for app in AXApp.allCases {
            XCTAssertThrowsError(try AXProfileRegistry.profile(for: app, bundleIdentifier: "fixture", version: "fixture-1")) {
                XCTAssertEqual($0 as? AXProfileError, .unverifiedProfile)
            }
        }
    }
}
