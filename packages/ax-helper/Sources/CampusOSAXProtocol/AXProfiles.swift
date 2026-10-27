import Foundation

/// An exact, reviewed selector used only after a concrete app build has been validated.
/// Selectors are standard AX roles plus an optional exact AXIdentifier; class names are never used.
public struct AXSelectorStep: Equatable, Sendable {
    fileprivate static let allowedRoles: Set<String> = [
        "AXApplication", "AXWindow", "AXGroup", "AXSplitGroup", "AXScrollArea", "AXTable",
        "AXOutline", "AXList", "AXRow", "AXOutlineRow", "AXCell", "AXStaticText",
        "AXTextField", "AXTextArea", "AXHeading", "AXLink", "AXButton", "AXDisclosureTriangle"
    ]
    public let role: String
    public let identifier: String?

    public init(role: String, identifier: String? = nil) throws {
        guard Self.allowedRoles.contains(role),
              identifier.map({ !$0.isEmpty && $0.utf8.count <= 128 }) ?? true else {
            throw AXProfileError.invalidProfile
        }
        self.role = role
        self.identifier = identifier
    }
}

/// Profiles are deliberately injected by reviewed code; there is no user-editable selector file.
public struct AXApplicationProfile: Equatable, Sendable {
    public let app: AXApp
    public let bundleIdentifier: String
    public let supportedVersions: Set<String>
    public let conversationPath: [AXSelectorStep]
    public let messageListPath: [AXSelectorStep]
    public let messageRole: String
    public let textRoles: Set<String>

    public init(app: AXApp, bundleIdentifier: String, supportedVersions: Set<String>, conversationPath: [AXSelectorStep],
                messageListPath: [AXSelectorStep], messageRole: String, textRoles: Set<String>) throws {
        guard !bundleIdentifier.isEmpty, bundleIdentifier.utf8.count <= 128,
              !supportedVersions.isEmpty, supportedVersions.allSatisfy({ !$0.isEmpty && !$0.contains("*") && $0.utf8.count <= 64 }),
              supportedVersions.count <= 20,
              !conversationPath.isEmpty, conversationPath.count <= 24,
              !messageListPath.isEmpty, messageListPath.count <= 24,
              AXSelectorStep.allowedRoles.contains(messageRole), !textRoles.isEmpty, textRoles.count <= 4,
              textRoles.isSubset(of: ["AXStaticText", "AXTextField", "AXTextArea"]) else { throw AXProfileError.invalidProfile }
        self.app = app
        self.bundleIdentifier = bundleIdentifier
        self.supportedVersions = supportedVersions
        self.conversationPath = conversationPath
        self.messageListPath = messageListPath
        self.messageRole = messageRole
        self.textRoles = textRoles
    }

    public func supports(bundleIdentifier candidateBundle: String, version: String) -> Bool {
        candidateBundle == bundleIdentifier && supportedVersions.contains(version)
    }
}

public enum AXProfileError: Error, Equatable {
    case invalidProfile
    case unverifiedProfile
    case identityMismatch
    case unsupportedVersion
    case selectorMissing
    case ambiguousSelector
    case scopeMismatch
    case windowUnavailable
    case boundsExceeded
}

/// A selected-text capture is authorized only by the exact target window title supplied by the user.
/// A matching heading elsewhere in the same window (for example, the sidebar) is insufficient.
public enum AXSelectionScope {
    public static func matches(focusedWindowTitle: String?, requestedTitle: String) -> Bool {
        !requestedTitle.isEmpty && focusedWindowTitle == requestedTitle
    }
}

/// Metadata only: choosing a background window never reads another window's contents.
public struct AXWindowMetadata: Equatable, Sendable {
    public let role: String?
    public let title: String?
    public let minimized: Bool?

    public init(role: String?, title: String?, minimized: Bool?) {
        self.role = role
        self.title = title
        self.minimized = minimized
    }
}

public enum AXWindowScope {
    public static let maximumWindows = 32

    public static func uniqueIndex(in windows: [AXWindowMetadata], requestedTitle: String) throws -> Int {
        guard windows.count <= maximumWindows else { throw AXProfileError.boundsExceeded }
        let matches = windows.indices.filter {
            windows[$0].role == "AXWindow" && AXSelectionScope.matches(focusedWindowTitle: windows[$0].title, requestedTitle: requestedTitle)
        }
        guard let index = matches.first else { throw AXProfileError.selectorMissing }
        guard matches.count == 1 else { throw AXProfileError.ambiguousSelector }
        guard windows[index].minimized == false else { throw AXProfileError.windowUnavailable }
        return index
    }
}

/// The shipping registry is empty until an app and exact version have passed authorized validation.
public enum AXProfileRegistry {
    public static let profiles: [AXApplicationProfile] = []

    public static func profile(for app: AXApp, bundleIdentifier: String, version: String) throws -> AXApplicationProfile {
        let candidates = profiles.filter { $0.app == app }
        guard let profile = candidates.first else { throw AXProfileError.unverifiedProfile }
        guard profile.supports(bundleIdentifier: bundleIdentifier, version: version) else {
            if profile.bundleIdentifier != bundleIdentifier { throw AXProfileError.identityMismatch }
            throw AXProfileError.unsupportedVersion
        }
        return profile
    }
}

/// A value-only tree shape for deterministic selector tests. Native AX values are not serializable here.
public struct SyntheticProfileNode: Equatable, Sendable {
    public let role: String
    public let identifier: String?
    public let title: String?
    public let value: String?
    public let children: [SyntheticProfileNode]

    public init(role: String, identifier: String? = nil, title: String? = nil, value: String? = nil,
                children: [SyntheticProfileNode] = []) {
        self.role = role
        self.identifier = identifier
        self.title = title
        self.value = value
        self.children = children
    }
}

public struct ProfileCaptureLimits: Equatable, Sendable {
    public let maximumNodes: Int
    public let maximumDepth: Int
    public let maximumOutputBytes: Int

    public init(maximumNodes: Int = 5_000, maximumDepth: Int = 48, maximumOutputBytes: Int = 256 * 1_024) {
        self.maximumNodes = maximumNodes
        self.maximumDepth = maximumDepth
        self.maximumOutputBytes = maximumOutputBytes
    }
}

public struct ProfileCaptureResult: Equatable, Sendable {
    public let appVersion: String
    public let coverage: String
    public let conversationTitle: String
    public let messages: [CapturedMessage]
}

/// Exercises exact profile selection and extraction against synthetic AX-shaped nodes only.
/// Production remains fail-closed until NativeAXCapture is supplied an approved versioned profile.
public enum AXProfileCapture {
    public static func capture(root: SyntheticProfileNode, profile: AXApplicationProfile,
                               bundleIdentifier: String, version: String, conversationTitle: String,
                               maximumMessages: Int, limits: ProfileCaptureLimits = .init()) throws -> ProfileCaptureResult {
        guard profile.supports(bundleIdentifier: bundleIdentifier, version: version) else {
            if profile.bundleIdentifier != bundleIdentifier { throw AXProfileError.identityMismatch }
            throw AXProfileError.unsupportedVersion
        }
        guard !conversationTitle.isEmpty, (1...100).contains(maximumMessages),
              limits.maximumNodes > 0, limits.maximumDepth >= 0, limits.maximumOutputBytes > 0 else {
            throw AXProfileError.boundsExceeded
        }
        var nodes = 0
        func match(_ candidates: [SyntheticProfileNode], step: AXSelectorStep, depth: Int) throws -> SyntheticProfileNode {
            guard depth <= limits.maximumDepth else { throw AXProfileError.boundsExceeded }
            nodes += candidates.count
            guard nodes <= limits.maximumNodes else { throw AXProfileError.boundsExceeded }
            let matches = candidates.filter { node in
                node.role == step.role && (step.identifier == nil || node.identifier == step.identifier)
            }
            guard !matches.isEmpty else { throw AXProfileError.selectorMissing }
            guard matches.count == 1, let selected = matches.first else { throw AXProfileError.ambiguousSelector }
            return selected
        }
        func follow(_ start: SyntheticProfileNode, path: [AXSelectorStep], depth: Int) throws -> SyntheticProfileNode {
            var current = start
            for (index, step) in path.enumerated() {
                current = try match(current.children, step: step, depth: depth + index + 1)
            }
            return current
        }

        let conversation = try follow(root, path: profile.conversationPath, depth: 0)
        guard conversation.title == conversationTitle else { throw AXProfileError.scopeMismatch }
        let messageList = try follow(conversation, path: profile.messageListPath, depth: profile.conversationPath.count)
        var messages: [CapturedMessage] = []
        var outputBytes = 0
        func textParts(_ node: SyntheticProfileNode, depth: Int) throws -> [String] {
            guard depth <= limits.maximumDepth else { throw AXProfileError.boundsExceeded }
            nodes += 1
            guard nodes <= limits.maximumNodes else { throw AXProfileError.boundsExceeded }
            var values: [String] = []
            if profile.textRoles.contains(node.role), let value = node.value { values.append(value) }
            for child in node.children { values += try textParts(child, depth: depth + 1) }
            return values
        }
        func collect(_ node: SyntheticProfileNode, depth: Int) throws {
            guard depth <= limits.maximumDepth else { throw AXProfileError.boundsExceeded }
            nodes += 1
            guard nodes <= limits.maximumNodes else { throw AXProfileError.boundsExceeded }
            if node.role == profile.messageRole {
                guard messages.count < maximumMessages else { throw AXProfileError.boundsExceeded }
                let parts = try node.children.flatMap { try textParts($0, depth: depth + 1) }
                let body = parts.joined(separator: "\n")
                outputBytes += body.utf8.count
                guard outputBytes <= limits.maximumOutputBytes else { throw AXProfileError.boundsExceeded }
                messages.append(CapturedMessage(text: body))
                return
            }
            for child in node.children { try collect(child, depth: depth + 1) }
        }
        try collect(messageList, depth: profile.conversationPath.count + profile.messageListPath.count)
        return ProfileCaptureResult(appVersion: version, coverage: "loaded-ui", conversationTitle: conversationTitle, messages: messages)
    }
}
