import XCTest

final class OnboardingTests: XCTestCase {
    private func capture(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    func testDeviceChoiceSignInAndResume() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launch()
        let personalDevice = app.webViews.buttons.matching(
            NSPredicate(format: "label CONTAINS[c] %@ OR label CONTAINS[c] %@", "Personlig", "Personal")
        ).firstMatch
        XCTAssertTrue(personalDevice.waitForExistence(timeout: 45), app.debugDescription)
        capture("01-device-choice")
        personalDevice.tap()
        let email = app.webViews.textFields.firstMatch
        XCTAssertTrue(email.waitForExistence(timeout: 30), app.debugDescription)
        let password = app.webViews.secureTextFields.firstMatch
        XCTAssertTrue(password.exists)
        capture("02-sign-in")
        XCUIDevice.shared.press(.home)
        app.activate()
        XCTAssertTrue(email.waitForExistence(timeout: 15))
        XCTAssertTrue(password.exists)
        app.terminate()
        app.launch()
        XCTAssertTrue(email.waitForExistence(timeout: 30), "Personal-device choice must survive a cold launch")
        XCTAssertTrue(password.exists)
    }
}
