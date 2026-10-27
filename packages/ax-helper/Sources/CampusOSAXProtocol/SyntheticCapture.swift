import Foundation
import Dispatch

/// A small semantic tree used only by local fixtures and protocol tests.
/// It is not populated from Accessibility APIs and must never be treated as a live capture.
public struct SyntheticAXNode: Equatable, Sendable {
    public let role: String
    public let text: String?
    public let children: [SyntheticAXNode]

    public init(role: String, text: String? = nil, children: [SyntheticAXNode] = []) {
        self.role = role
        self.text = text
        self.children = children
    }
}

public struct SyntheticAXFixture: Equatable, Sendable {
    public let app: AXApp
    public let sessionID: String
    public let root: SyntheticAXNode

    public init(app: AXApp, sessionID: String, root: SyntheticAXNode) {
        self.app = app
        self.sessionID = sessionID
        self.root = root
    }
}

public struct SyntheticAXMessage: Equatable, Sendable {
    public let body: String

    public init(body: String) { self.body = body }
}

public struct SyntheticAXCaptureResult: Equatable, Sendable {
    public let syntheticFixture: Bool
    public let coverage: String
    public let messages: [SyntheticAXMessage]

    fileprivate init(messages: [SyntheticAXMessage]) {
        self.syntheticFixture = true
        self.coverage = "loaded-ui"
        self.messages = messages
    }
}

public struct SyntheticAXCaptureLimits: Equatable, Sendable {
    public let maximumNodes: Int
    public let maximumDepth: Int
    public let maximumMessages: Int
    public let maximumOutputBytes: Int
    public let timeoutNanoseconds: UInt64

    public init(maximumNodes: Int = 10_000, maximumDepth: Int = 64, maximumMessages: Int = 500,
                maximumOutputBytes: Int = 512 * 1_024, timeoutNanoseconds: UInt64 = 2_000_000_000) {
        self.maximumNodes = maximumNodes
        self.maximumDepth = maximumDepth
        self.maximumMessages = maximumMessages
        self.maximumOutputBytes = maximumOutputBytes
        self.timeoutNanoseconds = timeoutNanoseconds
    }
}

public enum SyntheticAXCaptureError: Error, Equatable {
    case invalidLimits
    case permissionDenied
    case revoked
    case ambiguousScope
    case scopeChanged
    case nodeLimitExceeded
    case depthLimitExceeded
    case messageLimitExceeded
    case outputLimitExceeded
    case timedOut
}

/// Bounded, deterministic fixture verifier. The input is an in-memory synthetic tree;
/// this type has no APIs for locating applications, querying AX, or producing UI input.
public enum SyntheticAXCapture {
    public static func capture(
        _ fixture: SyntheticAXFixture,
        expectedSessionID: String,
        permissionGranted: () -> Bool,
        currentSessionID: () -> String?,
        limits: SyntheticAXCaptureLimits = SyntheticAXCaptureLimits(),
        now: () -> UInt64 = { DispatchTime.now().uptimeNanoseconds }
    ) throws -> SyntheticAXCaptureResult {
        guard limits.maximumNodes > 0, limits.maximumDepth >= 0, limits.maximumMessages > 0,
              limits.maximumOutputBytes > 0, limits.timeoutNanoseconds > 0 else {
            throw SyntheticAXCaptureError.invalidLimits
        }
        guard permissionGranted() else { throw SyntheticAXCaptureError.permissionDenied }
        guard fixture.sessionID == expectedSessionID,
              let initialSession = currentSessionID(), initialSession == expectedSessionID else {
            throw SyntheticAXCaptureError.ambiguousScope
        }

        let start = now()
        let (deadline, overflow) = start.addingReportingOverflow(limits.timeoutNanoseconds)
        let boundedDeadline = overflow ? UInt64.max : deadline
        var visitedNodes = 0
        var outputBytes = 0
        var messages: [SyntheticAXMessage] = []

        func checkState() throws {
            guard permissionGranted() else { throw SyntheticAXCaptureError.revoked }
            guard currentSessionID() == expectedSessionID else { throw SyntheticAXCaptureError.scopeChanged }
            guard now() < boundedDeadline else { throw SyntheticAXCaptureError.timedOut }
        }

        func visit(_ node: SyntheticAXNode, depth: Int) throws {
            try checkState()
            guard depth <= limits.maximumDepth else { throw SyntheticAXCaptureError.depthLimitExceeded }
            guard visitedNodes < limits.maximumNodes else { throw SyntheticAXCaptureError.nodeLimitExceeded }
            visitedNodes += 1

            if node.role == "message" {
                guard messages.count < limits.maximumMessages else {
                    throw SyntheticAXCaptureError.messageLimitExceeded
                }
                var textParts: [String] = []
                var messageBytes = 0
                func collectText(_ candidate: SyntheticAXNode, depth: Int) throws {
                    try checkState()
                    guard depth <= limits.maximumDepth else { throw SyntheticAXCaptureError.depthLimitExceeded }
                    guard visitedNodes < limits.maximumNodes else { throw SyntheticAXCaptureError.nodeLimitExceeded }
                    visitedNodes += 1
                    if candidate.role == "message" { return }
                    if candidate.role == "text", let text = candidate.text {
                        let separatorBytes = textParts.isEmpty ? 0 : 1
                        let (partBytes, partOverflow) = text.utf8.count.addingReportingOverflow(separatorBytes)
                        let (nextBytes, byteOverflow) = messageBytes.addingReportingOverflow(partBytes)
                        let (combinedBytes, combinedOverflow) = outputBytes.addingReportingOverflow(nextBytes)
                        guard !partOverflow, !byteOverflow, !combinedOverflow,
                              combinedBytes <= limits.maximumOutputBytes else {
                            throw SyntheticAXCaptureError.outputLimitExceeded
                        }
                        messageBytes = nextBytes
                        textParts.append(text)
                    }
                    for child in candidate.children { try collectText(child, depth: depth + 1) }
                }
                for child in node.children { try collectText(child, depth: depth + 1) }
                let body = textParts.joined(separator: "\n")
                let (nextBytes, byteOverflow) = outputBytes.addingReportingOverflow(body.utf8.count)
                guard !byteOverflow, nextBytes <= limits.maximumOutputBytes else {
                    throw SyntheticAXCaptureError.outputLimitExceeded
                }
                outputBytes = nextBytes
                messages.append(SyntheticAXMessage(body: body))
                return
            }

            for child in node.children { try visit(child, depth: depth + 1) }
        }

        try visit(fixture.root, depth: 0)
        try checkState()
        return SyntheticAXCaptureResult(messages: messages)
    }
}
