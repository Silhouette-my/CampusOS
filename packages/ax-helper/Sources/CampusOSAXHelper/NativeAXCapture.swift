import AppKit
import ApplicationServices
import CampusOSAXProtocol
import Dispatch
import Foundation

private enum NativeCaptureFailure: Error {
    case permissionRequired, appNotRunning, windowUnavailable, appVersionUnavailable, unsupportedVersion
    case selectorMissing, selectorAmbiguous, scopeMismatch, selectionUnavailable, scopeChanged, limitExceeded
    case axFailure(attribute: String, status: Int32)
}

/// One-shot, read-only AX path. It does not prompt, activate applications, set focus, or perform AX actions.
enum NativeAXCapture {
    static func response(for request: AXRequest, requestID: String?) -> AXResponse {
        if request.command == .probeCurrent { return probe(request, requestID: requestID) }
        if request.command == .captureSelection { return captureSelection(request, requestID: requestID) }
        guard request.command == .captureVisible, let app = request.app,
              let conversationTitle = request.conversationTitle else {
            return AXProtocol.response(for: request, requestID: requestID)
        }
        do {
            return try capture(app: app, conversationTitle: conversationTitle,
                               maximumMessages: request.maximumMessages ?? 50, requestID: requestID)
        } catch let failure as NativeCaptureFailure {
            let (code, message) = reason(for: failure)
            return AXResponse(requestID: requestID, ok: false, command: request.command.rawValue,
                code: code, message: message, fallback: "C0", app: app.rawValue,
                coverage: "unavailable", conversationTitle: conversationTitle)
        } catch {
            return AXResponse(requestID: requestID, ok: false, command: request.command.rawValue,
                code: "AX_READ_FAILED", message: "The selected conversation could not be read.", fallback: "C0",
                app: app.rawValue, coverage: "unavailable", conversationTitle: conversationTitle)
        }
    }

    private static func reason(for failure: NativeCaptureFailure) -> (String, String) {
        switch failure {
        case .permissionRequired: return ("AX_PERMISSION_REQUIRED", "macOS Accessibility permission is not enabled for this helper.")
        case .appNotRunning: return ("APP_NOT_RUNNING", "The selected, allowlisted app is not running; it will not be launched automatically.")
        case .windowUnavailable: return ("WINDOW_UNAVAILABLE", "The selected window is hidden, minimized, or its availability could not be verified.")
        case .appVersionUnavailable: return ("APP_VERSION_UNAVAILABLE", "The selected app version could not be verified.")
        case .unsupportedVersion: return ("PROFILE_UNVERIFIED", "No exact bundle and version selector profile has passed source validation.")
        case .selectorMissing: return ("SCOPE_NOT_FOUND", "The selected conversation or message list was not found in the current window.")
        case .selectorAmbiguous: return ("SCOPE_AMBIGUOUS", "The selected conversation or message list matched more than one control.")
        case .scopeMismatch: return ("SCOPE_MISMATCH", "The current conversation title does not match the explicitly selected scope.")
        case .selectionUnavailable: return ("SELECTION_UNAVAILABLE", "The focused control does not expose selected text.")
        case .scopeChanged: return ("SCOPE_CHANGED", "The selected app or conversation changed during capture.")
        case .limitExceeded: return ("LIMIT_EXCEEDED", "The current view exceeded the fixed capture limits.")
        case let .axFailure(attribute, status): return ("AX_READ_FAILED", "macOS did not expose the requested \(attribute) metadata (AX status \(status)).")
        }
    }

    private struct AppContext {
        let app: AXApp
        let bundleIdentifier: String
        let version: String
        let processIdentifier: pid_t
        let isActive: Bool
        let applicationElement: AXUIElement
        let targetWindow: AXUIElement
    }

    private static func expectedBundleIdentifier(for app: AXApp) -> String {
        app.bundleIdentifier
    }

    private static func context(for app: AXApp, windowTitle: String? = nil) throws -> AppContext {
        guard AXIsProcessTrusted() else { throw NativeCaptureFailure.permissionRequired } // query only; never prompts
        let expectedBundle = expectedBundleIdentifier(for: app)
        let candidates = NSRunningApplication.runningApplications(withBundleIdentifier: expectedBundle).filter { !$0.isTerminated }
        guard let application = candidates.first else { throw NativeCaptureFailure.appNotRunning }
        guard candidates.count == 1 else { throw NativeCaptureFailure.selectorAmbiguous }
        guard !application.isHidden else { throw NativeCaptureFailure.windowUnavailable }
        guard let bundleURL = application.bundleURL,
              let version = Bundle(url: bundleURL)?.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String else {
            throw NativeCaptureFailure.appVersionUnavailable
        }
        let applicationElement = AXUIElementCreateApplication(application.processIdentifier)
        AXUIElementSetMessagingTimeout(applicationElement, 1.0)
        let window: AXUIElement
        if let windowTitle {
            let windows = try elements(applicationElement, key: kAXWindowsAttribute as CFString, maximumCount: AXWindowScope.maximumWindows)
            let metadata = try windows.enumerated().map { index, candidate in
                do {
                    return AXWindowMetadata(role: try attribute(candidate, kAXRoleAttribute as CFString) as? String,
                                            title: try attribute(candidate, kAXTitleAttribute as CFString) as? String,
                                            minimized: try attribute(candidate, kAXMinimizedAttribute as CFString) as? Bool)
                } catch let NativeCaptureFailure.axFailure(attribute, status) {
                    throw NativeCaptureFailure.axFailure(attribute: "window[\(index)].\(attribute)", status: status)
                }
            }
            do { window = windows[try AXWindowScope.uniqueIndex(in: metadata, requestedTitle: windowTitle)] }
            catch AXProfileError.selectorMissing { throw NativeCaptureFailure.selectorMissing }
            catch AXProfileError.ambiguousSelector { throw NativeCaptureFailure.selectorAmbiguous }
            catch AXProfileError.windowUnavailable { throw NativeCaptureFailure.windowUnavailable }
            catch AXProfileError.boundsExceeded { throw NativeCaptureFailure.limitExceeded }
        } else {
            guard let windowValue = try attribute(applicationElement, kAXFocusedWindowAttribute as CFString) else {
                throw NativeCaptureFailure.selectorMissing
            }
            window = windowValue as! AXUIElement
            guard try attribute(window, kAXMinimizedAttribute as CFString) as? Bool == false else {
                throw NativeCaptureFailure.windowUnavailable
            }
        }
        AXUIElementSetMessagingTimeout(window, 1.0)
        return AppContext(app: app, bundleIdentifier: expectedBundle, version: version,
                          processIdentifier: application.processIdentifier, isActive: application.isActive,
                          applicationElement: applicationElement, targetWindow: window)
    }

    private struct ProbeBudget {
        var visited = 0
        var descriptors: [AXElementDescriptor] = []
        let deadline = DispatchTime.now().uptimeNanoseconds + 1_000_000_000

        mutating func tick() throws {
            visited += 1
            guard visited <= 500, DispatchTime.now().uptimeNanoseconds < deadline else {
                throw NativeCaptureFailure.limitExceeded
            }
        }
    }

    private static let reportedAttributes: Set<String> = [
        "AXRole", "AXSubrole", "AXTitle", "AXDescription", "AXIdentifier", "AXChildren", "AXValue", "AXSelectedText"
    ]
    private static let reportedRoles: Set<String> = [
        "AXApplication", "AXWindow", "AXGroup", "AXSplitGroup", "AXScrollArea", "AXTable", "AXOutline",
        "AXList", "AXRow", "AXOutlineRow", "AXCell", "AXStaticText", "AXTextField", "AXTextArea", "AXHeading"
    ]

    private static func probe(_ request: AXRequest, requestID: String?) -> AXResponse {
        guard let app = request.app, let expectedTitle = request.conversationTitle else {
            return AXProtocol.response(for: request, requestID: requestID)
        }
        do {
            let before = try context(for: app, windowTitle: expectedTitle)
            let windowTitle = try attribute(before.targetWindow, kAXTitleAttribute as CFString) as? String
            guard AXSelectionScope.matches(focusedWindowTitle: windowTitle, requestedTitle: expectedTitle) else {
                throw NativeCaptureFailure.scopeMismatch
            }
            var budget = ProbeBudget()
            try scanDescriptors(in: before.targetWindow, budget: &budget)
            let after = try context(for: app, windowTitle: expectedTitle)
            guard sameIdentity(before, after) else { throw NativeCaptureFailure.scopeChanged }
            let afterWindowTitle = try attribute(after.targetWindow, kAXTitleAttribute as CFString) as? String
            guard AXSelectionScope.matches(focusedWindowTitle: afterWindowTitle, requestedTitle: expectedTitle) else {
                throw NativeCaptureFailure.scopeChanged
            }
            let activity = before.isActive || after.isActive ? "Target app was active at a boundary check." : "Target app was inactive at both boundary checks."
            return AXResponse(requestID: requestID, ok: true, command: request.command.rawValue,
                message: "Bounded metadata sample only (up to 64 elements); not a complete UI tree. No message text captured and no profile created. \(activity)", app: app.rawValue,
                appVersion: before.version, coverage: "descriptor-only", conversationTitle: expectedTitle,
                elements: budget.descriptors)
        } catch let failure as NativeCaptureFailure {
            let (code, message) = reason(for: failure)
            return AXResponse(requestID: requestID, ok: false, command: request.command.rawValue,
                code: code, message: message, fallback: "C0", app: app.rawValue,
                coverage: "unavailable", conversationTitle: expectedTitle)
        } catch {
            return AXResponse(requestID: requestID, ok: false, command: request.command.rawValue,
                code: "AX_READ_FAILED", message: "The requested metadata probe could not be completed.", fallback: "C0",
                app: app.rawValue, coverage: "unavailable", conversationTitle: expectedTitle)
        }
    }

    private static func captureSelection(_ request: AXRequest, requestID: String?) -> AXResponse {
        guard let app = request.app, let expectedTitle = request.conversationTitle else {
            return AXProtocol.response(for: request, requestID: requestID)
        }
        do {
            let before = try context(for: app, windowTitle: expectedTitle)
            let windowTitle = try attribute(before.targetWindow, kAXTitleAttribute as CFString) as? String
            guard AXSelectionScope.matches(focusedWindowTitle: windowTitle, requestedTitle: expectedTitle) else {
                throw NativeCaptureFailure.scopeMismatch
            }
            guard let focusedValue = try attribute(before.applicationElement, kAXFocusedUIElementAttribute as CFString) else {
                throw NativeCaptureFailure.selectionUnavailable
            }
            let focused = focusedValue as! AXUIElement
            guard let focusedWindowValue = try attribute(focused, kAXWindowAttribute as CFString),
                  CFEqual(focusedWindowValue as! AXUIElement, before.targetWindow) else {
                throw NativeCaptureFailure.selectionUnavailable
            }
            let focusedRole = try attribute(focused, kAXRoleAttribute as CFString) as? String
            guard ["AXStaticText", "AXTextField", "AXTextArea"].contains(focusedRole ?? ""),
                  let selectedText = try attribute(focused, kAXSelectedTextAttribute as CFString) as? String,
                  !selectedText.isEmpty, selectedText.utf8.count <= 128 * 1_024 else {
                throw NativeCaptureFailure.selectionUnavailable
            }
            let after = try context(for: app, windowTitle: expectedTitle)
            guard sameIdentity(before, after) else { throw NativeCaptureFailure.scopeChanged }
            guard let afterFocusedValue = try attribute(after.applicationElement, kAXFocusedUIElementAttribute as CFString) else {
                throw NativeCaptureFailure.scopeChanged
            }
            let afterFocused = afterFocusedValue as! AXUIElement
            guard CFEqual(focused, afterFocused),
                  let afterWindowValue = try attribute(afterFocused, kAXWindowAttribute as CFString),
                  CFEqual(afterWindowValue as! AXUIElement, after.targetWindow) else {
                throw NativeCaptureFailure.scopeChanged
            }
            let afterSelection = try attribute(afterFocused, kAXSelectedTextAttribute as CFString) as? String
            let afterWindowTitle = try attribute(after.targetWindow, kAXTitleAttribute as CFString) as? String
            guard afterSelection == selectedText,
                  AXSelectionScope.matches(focusedWindowTitle: afterWindowTitle, requestedTitle: expectedTitle) else {
                throw NativeCaptureFailure.scopeChanged
            }
            return AXResponse(requestID: requestID, ok: true, command: request.command.rawValue,
                message: "Explicit focused-text selection captured for review; message semantics were not assessed.",
                app: app.rawValue, appVersion: before.version, coverage: "user-selection",
                conversationTitle: expectedTitle, selectedText: selectedText)
        } catch let failure as NativeCaptureFailure {
            let (code, message) = reason(for: failure)
            return AXResponse(requestID: requestID, ok: false, command: request.command.rawValue,
                code: code, message: message, fallback: "C0", app: app.rawValue,
                coverage: "unavailable", conversationTitle: expectedTitle)
        } catch {
            return AXResponse(requestID: requestID, ok: false, command: request.command.rawValue,
                code: "AX_READ_FAILED", message: "The selected text could not be read.", fallback: "C0",
                app: app.rawValue, coverage: "unavailable", conversationTitle: expectedTitle)
        }
    }

    private static func sameIdentity(_ first: AppContext, _ second: AppContext) -> Bool {
        first.app == second.app && first.bundleIdentifier == second.bundleIdentifier &&
            first.version == second.version && first.processIdentifier == second.processIdentifier &&
            CFEqual(first.targetWindow, second.targetWindow)
    }

    private static func scanDescriptors(in root: AXUIElement, budget: inout ProbeBudget) throws {
        // Sample breadth first so a sidebar cannot consume the entire descriptor budget.
        // Stop at the advertised sample size; never traverse the rest of the tree for completeness.
        var queue: [(element: AXUIElement, path: String, depth: Int)] = [(root, "p:0", 0)]
        var next = 0
        while next < queue.count, budget.descriptors.count < 64 {
            let (element, path, depth) = queue[next]
            next += 1
            try budget.tick()
            guard depth <= 12 else { throw NativeCaptureFailure.limitExceeded }
            do {
                let role = try attribute(element, kAXRoleAttribute as CFString) as? String ?? ""
                let names = try attributeNames(element).filter { reportedAttributes.contains($0) }.sorted()
                if reportedRoles.contains(role) {
                    budget.descriptors.append(AXElementDescriptor(path: path, role: role, attributes: names))
                }
                if budget.descriptors.count == 64 { break }
                let childElements = try children(element, maximumCount: 500)
                guard queue.count + childElements.count <= 500 else { throw NativeCaptureFailure.limitExceeded }
                for (index, child) in childElements.enumerated() {
                    queue.append((child, "\(path).\(index)", depth + 1))
                }
            } catch let NativeCaptureFailure.axFailure(attribute, status) {
                throw NativeCaptureFailure.axFailure(attribute: "\(path).\(attribute)", status: status)
            }
        }
    }

    private static func attributeNames(_ element: AXUIElement) throws -> [String] {
        var names: CFArray?
        let result = AXUIElementCopyAttributeNames(element, &names)
        guard result == .success else {
            if result == .attributeUnsupported || result == .noValue { return [] }
            throw NativeCaptureFailure.axFailure(attribute: "attribute-names", status: result.rawValue)
        }
        let attributeNames = (names as? [String]) ?? []
        guard attributeNames.count <= 128 else { throw NativeCaptureFailure.limitExceeded }
        return attributeNames
    }

    private static func capture(app: AXApp, conversationTitle: String, maximumMessages: Int,
                                requestID: String?) throws -> AXResponse {
        // Gate before any accessibility API or app identity lookup. No checked-in profile currently passes live validation.
        guard let profile = AXProfileRegistry.profiles.first(where: { $0.app == app }) else {
            throw NativeCaptureFailure.unsupportedVersion
        }
        let before = try context(for: app)
        guard profile.supports(bundleIdentifier: before.bundleIdentifier, version: before.version) else {
            throw NativeCaptureFailure.unsupportedVersion
        }
        let conversation = try follow(profile.conversationPath, from: before.targetWindow)
        guard try attribute(conversation, kAXTitleAttribute as CFString) as? String == conversationTitle else {
            throw NativeCaptureFailure.scopeMismatch
        }
        let messageList = try follow(profile.messageListPath, from: conversation)
        var budget = ReadBudget()
        let messages = try collectMessages(from: messageList, profile: profile, depth: 0,
                                           maximumMessages: maximumMessages, budget: &budget)
        let after = try context(for: app)
        guard sameIdentity(before, after) else { throw NativeCaptureFailure.scopeChanged }
        let afterConversation = try follow(profile.conversationPath, from: after.targetWindow)
        let afterMessageList = try follow(profile.messageListPath, from: afterConversation)
        guard CFEqual(conversation, afterConversation), CFEqual(messageList, afterMessageList),
              try attribute(afterConversation, kAXTitleAttribute as CFString) as? String == conversationTitle else {
            throw NativeCaptureFailure.scopeChanged
        }
        return AXResponse(requestID: requestID, ok: true, command: AXCommand.captureVisible.rawValue,
            message: "Captured only the selected conversation's currently exposed text.", app: app.rawValue,
            appVersion: before.version, coverage: "loaded-ui", conversationTitle: conversationTitle, messages: messages)
    }

    private static func attribute(_ element: AXUIElement, _ key: CFString) throws -> Any? {
        var value: CFTypeRef?
        let result = AXUIElementCopyAttributeValue(element, key, &value)
        guard result == .success else {
            if result == .attributeUnsupported || result == .noValue { return nil }
            throw NativeCaptureFailure.axFailure(attribute: key as String, status: result.rawValue)
        }
        return value
    }

    private static func children(_ element: AXUIElement, maximumCount: Int = 5_000) throws -> [AXUIElement] {
        try elements(element, key: kAXChildrenAttribute as CFString, maximumCount: maximumCount)
    }

    private static func elements(_ element: AXUIElement, key: CFString, maximumCount: Int) throws -> [AXUIElement] {
        var count: CFIndex = 0
        let countResult = AXUIElementGetAttributeValueCount(element, key, &count)
        if countResult == .attributeUnsupported || countResult == .noValue { return [] }
        guard countResult == .success else { throw NativeCaptureFailure.axFailure(attribute: key as String, status: countResult.rawValue) }
        guard count >= 0, count <= maximumCount else { throw NativeCaptureFailure.limitExceeded }
        guard count > 0 else { return [] }
        var values: CFArray?
        let copyResult = AXUIElementCopyAttributeValues(element, key, 0, count, &values)
        guard copyResult == .success, let values,
              let result = values as? [AXUIElement], result.count <= maximumCount else {
            throw NativeCaptureFailure.axFailure(attribute: key as String, status: copyResult.rawValue)
        }
        return result
    }

    private static func matches(_ element: AXUIElement, _ step: AXSelectorStep) throws -> Bool {
        guard try attribute(element, kAXRoleAttribute as CFString) as? String == step.role else { return false }
        guard let identifier = step.identifier else { return true }
        return try attribute(element, kAXIdentifierAttribute as CFString) as? String == identifier
    }

    private static func follow(_ path: [AXSelectorStep], from root: AXUIElement) throws -> AXUIElement {
        var current = root
        for step in path {
            let found = try children(current).filter { try matches($0, step) }
            guard !found.isEmpty else { throw NativeCaptureFailure.selectorMissing }
            guard found.count == 1, let selected = found.first else { throw NativeCaptureFailure.selectorAmbiguous }
            current = selected
        }
        return current
    }

    private struct ReadBudget {
        var nodes = 0
        var outputBytes = 0
        var messages = 0
        let deadline = DispatchTime.now().uptimeNanoseconds + 2_000_000_000

        mutating func tick() throws {
            nodes += 1
            guard nodes <= 5_000, DispatchTime.now().uptimeNanoseconds < deadline else {
                throw NativeCaptureFailure.limitExceeded
            }
        }
    }

    private static func textValues(from element: AXUIElement, profile: AXApplicationProfile,
                                   depth: Int, budget: inout ReadBudget) throws -> [String] {
        try budget.tick()
        guard depth <= 48 else { throw NativeCaptureFailure.limitExceeded }
        let role = try attribute(element, kAXRoleAttribute as CFString) as? String
        var result: [String] = []
        if let role, profile.textRoles.contains(role),
           let value = try attribute(element, kAXValueAttribute as CFString) as? String {
            budget.outputBytes += value.utf8.count
            guard budget.outputBytes <= 256 * 1_024 else { throw NativeCaptureFailure.limitExceeded }
            result.append(value)
        }
        for child in try children(element) {
            result += try textValues(from: child, profile: profile, depth: depth + 1, budget: &budget)
        }
        return result
    }

    private static func collectMessages(from element: AXUIElement, profile: AXApplicationProfile,
                                        depth: Int, maximumMessages: Int,
                                        budget: inout ReadBudget) throws -> [CapturedMessage] {
        try budget.tick()
        guard depth <= 48 else { throw NativeCaptureFailure.limitExceeded }
        let role = try attribute(element, kAXRoleAttribute as CFString) as? String
        if role == profile.messageRole {
            guard budget.messages < maximumMessages else { throw NativeCaptureFailure.limitExceeded }
            budget.messages += 1
            let parts = try children(element).flatMap {
                try textValues(from: $0, profile: profile, depth: depth + 1, budget: &budget)
            }
            return [CapturedMessage(text: parts.joined(separator: "\n"))]
        }
        var result: [CapturedMessage] = []
        for child in try children(element) {
            let found = try collectMessages(from: child, profile: profile, depth: depth + 1,
                                            maximumMessages: maximumMessages, budget: &budget)
            result += found
            guard result.count <= maximumMessages else { throw NativeCaptureFailure.limitExceeded }
        }
        return result
    }
}
