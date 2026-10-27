import Foundation
import CoreFoundation

public enum AXCommand: String, CaseIterable, Sendable {
    case status
    case captureVisible = "capture-visible"
    case probeCurrent = "probe-current"
    case captureSelection = "capture-selection"
    case watchCurrent = "watch-current"
    case stop
}

public enum AXApp: String, CaseIterable, Sendable {
    case dingtalk
    case wechat
    case qq
    case lark

    public var bundleIdentifier: String {
        switch self {
        case .dingtalk: return "com.alibaba.DingTalkMac"
        case .wechat: return "com.tencent.xinWeChat"
        case .qq: return "com.tencent.qq"
        case .lark: return "com.bytedance.macos.feishu"
        }
    }
}

public struct AXRequest: Equatable, Sendable {
    public let command: AXCommand
    public let app: AXApp?
    public let conversationTitle: String?
    public let maximumMessages: Int?

    public init(command: AXCommand, app: AXApp? = nil, conversationTitle: String? = nil, maximumMessages: Int? = nil) {
        self.command = command
        self.app = app
        self.conversationTitle = conversationTitle
        self.maximumMessages = maximumMessages
    }
}

public struct AXResponse: Codable, Equatable, Sendable {
    public let protocolVersion: Int
    public let requestID: String?
    public let ok: Bool
    public let command: String
    public let code: String?
    public let message: String
    public let fallback: String?
    public let permission: String?
    public let profiles: [ProfileStatus]?
    public let app: String?
    public let appVersion: String?
    public let coverage: String?
    public let conversationTitle: String?
    public let messages: [CapturedMessage]?
    public let elements: [AXElementDescriptor]?
    public let selectedText: String?

    public init(
        requestID: String? = nil,
        ok: Bool,
        command: String,
        code: String? = nil,
        message: String,
        fallback: String? = nil,
        permission: String? = nil,
        profiles: [ProfileStatus]? = nil,
        app: String? = nil,
        appVersion: String? = nil,
        coverage: String? = nil,
        conversationTitle: String? = nil,
        messages: [CapturedMessage]? = nil,
        elements: [AXElementDescriptor]? = nil,
        selectedText: String? = nil
    ) {
        self.protocolVersion = 1
        self.requestID = requestID
        self.ok = ok
        self.command = command
        self.code = code
        self.message = message
        self.fallback = fallback
        self.permission = permission
        self.profiles = profiles
        self.app = app
        self.appVersion = appVersion
        self.coverage = coverage
        self.conversationTitle = conversationTitle
        self.messages = messages
        self.elements = elements
        self.selectedText = selectedText
    }
}

public struct CapturedMessage: Codable, Equatable, Sendable {
    public let text: String
    public init(text: String) { self.text = text }
}

public struct AXElementDescriptor: Codable, Equatable, Sendable {
    public let path: String
    public let role: String
    public let attributes: [String]

    public init(path: String, role: String, attributes: [String]) {
        self.path = path
        self.role = role
        self.attributes = attributes
    }
}

public struct ProfileStatus: Codable, Equatable, Sendable {
    public let app: String
    public let state: String
    public let reason: String

    public init(app: AXApp, state: String, reason: String) {
        self.app = app.rawValue
        self.state = state
        self.reason = reason
    }
}

public enum AXProtocolError: Error, Equatable {
    case emptyRequest
    case requestTooLarge
    case invalidJSON
    case invalidShape
    case unsupportedVersion
    case unknownCommand
    case unknownApp
    case unexpectedField
    case missingApp
    case appNotAllowedForCommand
    case invalidScope
    case invalidMessageLimit
}

public enum AXProtocol {
    public static let maximumRequestBytes = 4_096

    /// Parses one newline-delimited request. Unknown fields and coercions are rejected.
    public static func parse(_ data: Data) throws -> AXRequest {
        guard !data.isEmpty else { throw AXProtocolError.emptyRequest }
        guard data.count <= maximumRequestBytes else { throw AXProtocolError.requestTooLarge }

        let object: Any
        do {
            object = try JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed])
        } catch {
            throw AXProtocolError.invalidJSON
        }
        guard let fields = object as? [String: Any] else { throw AXProtocolError.invalidShape }
        guard let versionNumber = fields["protocolVersion"] as? NSNumber,
              CFGetTypeID(versionNumber) != CFBooleanGetTypeID(),
              versionNumber.doubleValue == 1 else {
            throw AXProtocolError.unsupportedVersion
        }
        guard let commandName = fields["command"] as? String,
              let command = AXCommand(rawValue: commandName) else {
            throw AXProtocolError.unknownCommand
        }
        if let id = fields["requestID"], !(id is String) {
            throw AXProtocolError.invalidShape
        }

        let permittedKeys: Set<String> = ["protocolVersion", "command", "requestID", "app", "scope"]
        guard Set(fields.keys).isSubset(of: permittedKeys) else { throw AXProtocolError.unexpectedField }

        let app: AXApp?
        if let rawApp = fields["app"] {
            guard let name = rawApp as? String, let parsed = AXApp(rawValue: name) else {
                throw AXProtocolError.unknownApp
            }
            app = parsed
        } else {
            app = nil
        }
        var conversationTitle: String?
        var maximumMessages: Int?
        if let rawScope = fields["scope"] {
            guard let scope = rawScope as? [String: Any], Set(scope.keys).isSubset(of: ["conversationTitle", "maximumMessages"]) else { throw AXProtocolError.invalidScope }
            if let title = scope["conversationTitle"] as? String,
               !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, title.utf8.count <= 256 {
                conversationTitle = title
            } else {
                throw AXProtocolError.invalidScope
            }
            if let rawLimit = scope["maximumMessages"] {
                guard let number = rawLimit as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
                      number.doubleValue.rounded(.towardZero) == number.doubleValue,
                      (1...100).contains(number.intValue) else { throw AXProtocolError.invalidMessageLimit }
                maximumMessages = number.intValue
            } else if command == .captureVisible {
                maximumMessages = 50
            }
        }
        switch command {
        case .status, .stop:
            guard app == nil, conversationTitle == nil else { throw AXProtocolError.appNotAllowedForCommand }
        case .captureVisible, .watchCurrent, .probeCurrent, .captureSelection:
            guard app != nil else { throw AXProtocolError.missingApp }
            if command == .captureVisible, conversationTitle == nil { throw AXProtocolError.invalidScope }
            if command == .watchCurrent, conversationTitle != nil { throw AXProtocolError.appNotAllowedForCommand }
            if command == .probeCurrent || command == .captureSelection,
               conversationTitle == nil || maximumMessages != nil { throw AXProtocolError.invalidScope }
        }
        return AXRequest(command: command, app: app, conversationTitle: conversationTitle, maximumMessages: maximumMessages)
    }

    public static func response(for request: AXRequest, requestID: String? = nil) -> AXResponse {
        switch request.command {
        case .status:
            return AXResponse(
                requestID: requestID,
                ok: true,
                command: request.command.rawValue,
                message: "Protocol ready; no application profile has passed an authorized accessibility probe.",
                permission: "not_requested",
                profiles: AXApp.allCases.map {
                    ProfileStatus(app: $0, state: "unsupported", reason: "No authorized, versioned profile is configured.")
                }
            )
        case .stop:
            return AXResponse(requestID: requestID, ok: true, command: request.command.rawValue, message: "Stopped.")
        case .captureVisible:
            return AXResponse(
                requestID: requestID,
                ok: false,
                command: request.command.rawValue,
                code: "PROFILE_UNVERIFIED",
                message: "No exact bundle/version accessibility profile has passed an authorized source validation.",
                fallback: "C0",
                app: request.app?.rawValue,
                coverage: "unavailable",
                conversationTitle: request.conversationTitle
            )
        case .probeCurrent, .captureSelection:
            return AXResponse(requestID: requestID, ok: false, command: request.command.rawValue, code: "UNAVAILABLE",
                message: "The current-window connector action is unavailable.", fallback: "C0", app: request.app?.rawValue,
                coverage: "unavailable", conversationTitle: request.conversationTitle)
        case .watchCurrent:
            return AXResponse(requestID: requestID, ok: false, command: request.command.rawValue, code: "UNSUPPORTED_OBSERVATION", message: "Continuous observation is not configured for any application profile.", fallback: "C0", app: request.app?.rawValue, coverage: "unavailable")
        }
    }

    public static func encode(_ response: AXResponse) throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        var data = try encoder.encode(response)
        data.append(0x0A)
        return data
    }
}
