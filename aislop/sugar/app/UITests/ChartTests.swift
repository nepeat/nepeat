import Vision
import XCTest

#if targetEnvironment(simulator)
  final class ChartTests: XCTestCase {
    func testScrubbingShowsValueAndTime() throws {
      let app = XCUIApplication()
      app.launchArguments = ["-demo", "YES", "-AppleLocale", "en_US"]
      app.launch()
      let picker = app.buttons["6h"].firstMatch
      XCTAssertTrue(picker.waitForExistence(timeout: 10))
      let window = app.windows.firstMatch
      let y = picker.frame.minY - 100
      let origin = window.coordinate(withNormalizedOffset: .zero)
      let start = origin.withOffset(CGVector(dx: picker.frame.midX, dy: y))
      let end = origin.withOffset(CGVector(dx: app.buttons["7d"].firstMatch.frame.midX, dy: y))
      let captured = expectation(description: "Capture while the finger is down")
      let left = app.buttons["1h"].firstMatch.frame.minX
      let right = app.buttons["14d"].firstMatch.frame.maxX
      let crop = CGRect(x: left, y: 64, width: right - left, height: y - 64)
      DispatchQueue.global().asyncAfter(deadline: .now() + 1) {
        defer { captured.fulfill() }
        let shots = (0..<3).map { _ in
          Thread.sleep(forTimeInterval: 0.5)
          return XCUIScreen.main.screenshot()
        }
        do {
          for shot in shots {
            if try Self.hasTooltip(shot, in: crop) { return }
          }
          for shot in shots { self.add(XCTAttachment(screenshot: shot)) }
          XCTFail("Missing glucose value and time above the drag")
        } catch { XCTFail(error.localizedDescription) }
      }
      start.press(forDuration: 0.3, thenDragTo: end, withVelocity: .fast, thenHoldForDuration: 3)
      wait(for: [captured], timeout: 25)
    }

    private static func hasTooltip(_ shot: XCUIScreenshot, in crop: CGRect) throws -> Bool {
      let image = UIGraphicsImageRenderer(size: crop.size).image { _ in
        shot.image.draw(at: CGPoint(x: -crop.minX, y: -crop.minY))
      }
      let request = VNRecognizeTextRequest()
      request.usesLanguageCorrection = false
      try VNImageRequestHandler(cgImage: XCTUnwrap(image.cgImage)).perform([request])
      let text = (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }
        .joined(separator: " ")
      let pattern = #"\b\d{2,3}(?:\.\d)?\s+\d{1,2}:\d{2}(?!\d)"#
      return text.range(of: pattern, options: .regularExpression) != nil
    }
  }
#endif
