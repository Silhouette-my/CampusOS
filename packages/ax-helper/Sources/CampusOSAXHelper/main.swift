import Foundation
import CampusOSAXProtocol

private enum InputLine {
    case line(Data)
    case tooLarge
}

// Read one byte at a time so even an oversized stdin line cannot be buffered unboundedly.
private func readBoundedLine(maximumBytes: Int) -> InputLine? {
    var bytes = Data()
    var exceeded = false
    while let byte = try? FileHandle.standardInput.read(upToCount: 1), let value = byte.first {
        if value == 0x0A { return exceeded ? .tooLarge : .line(bytes) }
        if bytes.count < maximumBytes {
            bytes.append(value)
        } else {
            exceeded = true
        }
    }
    if exceeded { return .tooLarge }
    return bytes.isEmpty ? nil : .line(bytes)
}

// One JSON request per line; stdout is reserved for protocol responses.
while let input = readBoundedLine(maximumBytes: AXProtocol.maximumRequestBytes) {
    guard case let .line(requestData) = input else {
        let response = AXResponse(
            ok: false,
            command: "invalid-request",
            code: "requestTooLarge",
            message: "Request rejected by the strict protocol parser."
        )
        FileHandle.standardOutput.write(try AXProtocol.encode(response))
        continue
    }
    do {
        let request = try AXProtocol.parse(requestData)
        let requestID = (try? JSONSerialization.jsonObject(with: requestData)) as? [String: Any]
        let id = requestID?["requestID"] as? String
        let response = [.captureVisible, .probeCurrent, .captureSelection].contains(request.command)
            ? NativeAXCapture.response(for: request, requestID: id)
            : AXProtocol.response(for: request, requestID: id)
        FileHandle.standardOutput.write(try AXProtocol.encode(response))
        if request.command == .stop { break }
    } catch let error as AXProtocolError {
        let response = AXResponse(
            ok: false,
            command: "invalid-request",
            code: String(describing: error),
            message: "Request rejected by the strict protocol parser."
        )
        if let bytes = try? AXProtocol.encode(response) {
            FileHandle.standardOutput.write(bytes)
        }
    } catch {
        let response = AXResponse(
            ok: false,
            command: "invalid-request",
            code: "responseEncodingFailure",
            message: "The request could not be processed."
        )
        guard let bytes = try? AXProtocol.encode(response) else { exit(EXIT_FAILURE) }
        FileHandle.standardOutput.write(bytes)
    }
}
