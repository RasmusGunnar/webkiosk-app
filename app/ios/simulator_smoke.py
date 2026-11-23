"""Build and test the bundled app on fresh iPhone and iPad simulators with Xcode."""
import hashlib
import json
import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import sys
import tempfile


def output(*args):
    return subprocess.check_output(list(args), text=True).strip()


def run(*args):
    subprocess.run(list(args), check=True)


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    if sys.platform != "darwin":
        raise SystemExit("macOS and Xcode are required.")
    if len(sys.argv) != 2:
        raise SystemExit("Pass a new directory for receipts and screenshots.")
    evidence = Path(sys.argv[1]).resolve()
    evidence.mkdir(parents=True, exist_ok=False)
    app = Path(__file__).resolve().parents[1]
    os.chdir(app)
    sdk = output("xcrun", "--sdk", "iphoneos", "--show-sdk-version")
    if int(sdk.split(".")[0]) < 26:
        raise SystemExit("Select Xcode with the iOS 26 SDK or newer.")
    receipt = {"commit": output("git", "rev-parse", "HEAD"), "xcode": output("xcodebuild", "-version"),
               "deviceSdk": sdk, "bundle": "dk.rasmusgunnar.familiekalender", "simulators": {}}
    inventory = json.loads(output("xcrun", "simctl", "list", "-j"))
    runtimes = [r for r in inventory["runtimes"] if r["isAvailable"] and
                r["identifier"].startswith("com.apple.CoreSimulator.SimRuntime.iOS-") and
                int(r["version"].split(".")[0]) >= 26]
    if not runtimes:
        raise SystemExit("Install an available iOS 26 or newer Simulator runtime in Xcode.")
    runtime = max(runtimes, key=lambda r: tuple(map(int, r["version"].split("."))))
    device_types = runtime.get("supportedDeviceTypes") or inventory["devicetypes"]
    receipt["runtime"] = runtime["identifier"]
    def save():
        (evidence / "receipt.json").write_text(json.dumps(receipt, indent=2) + "\n")
    save()
    with tempfile.TemporaryDirectory(prefix="familiekalender-xcode-") as temp:
        work = Path(temp)
        base = ["xcodebuild", "-project", "ios/App/App.xcodeproj", "-scheme", "App",
                "-derivedDataPath", work / "Build", "-clonedSourcePackagesDirPath", work / "Packages",
                "-jobs", "3"]
        run(*base, "-configuration", "Debug", "-destination", "generic/platform=iOS Simulator", "build-for-testing")
        bundle = work / "Build/Build/Products/Debug-iphonesimulator/App.app"
        info = plistlib.loads((bundle / "Info.plist").read_bytes())
        if info["CFBundleIdentifier"] != receipt["bundle"] or not (bundle / "public/index.html").is_file():
            raise SystemExit("Unexpected application or missing bundled web assets.")
        receipt["simulatorBinarySha256"] = digest(bundle / info["CFBundleExecutable"])
        manifests = sorted(bundle.rglob("PrivacyInfo.xcprivacy"))
        for manifest in manifests:
            plistlib.loads(manifest.read_bytes())
        if bundle / "PrivacyInfo.xcprivacy" not in manifests:
            raise SystemExit("The app privacy manifest is missing.")
        receipt["privacyManifests"] = [str(path.relative_to(bundle)) for path in manifests]
        resolved = app / "ios/App/App.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved"
        shutil.copy2(resolved, evidence / "Package.resolved")
        save()
        for family, preferred in [("iPhone", "Pro Max"), ("iPad", "13-inch")]:
            candidates = [d for d in device_types if d["name"].startswith(family)]
            choices = [d for d in candidates if preferred in d["name"]] or candidates
            if not choices:
                raise SystemExit(f"No {family} device type in {runtime['name']}.")
            device = choices[-1]
            udid = output("xcrun", "simctl", "create", f"Familiekalender-{family}",
                          device["identifier"], runtime["identifier"])
            try:
                run("xcrun", "simctl", "boot", udid)
                run("xcrun", "simctl", "bootstatus", udid, "-b")
                result = work / f"{family}.xcresult"
                run(*base, "-configuration", "Debug", "-destination", f"id={udid}",
                    "-parallel-testing-enabled", "NO", "-resultBundlePath", result,
                    "-only-testing:AppUITests", "test-without-building")
                summary = json.loads(output("xcrun", "xcresulttool", "get", "test-results", "summary", "--path", result))
                if summary.get("passedTests", 0) < 1 or summary.get("failedTests", 0):
                    raise SystemExit(f"{family} has no passing UI test or reported a failure.")
                exported = work / f"{family}-attachments"
                run("xcrun", "xcresulttool", "export", "attachments", "--path", result, "--output-path", exported)
                images = [f for f in exported.rglob("*") if f.suffix.lower() in (".png", ".jpg", ".jpeg")]
                if len(images) < 2:
                    raise SystemExit(f"{family} is missing native XCTest screenshots.")
                folder = evidence / family
                folder.mkdir()
                for source in images:
                    shutil.copy2(source, folder / source.name)
                for manifest in exported.rglob("manifest.json"):
                    shutil.copy2(manifest, folder / "attachments.json")
                receipt["simulators"][family] = {"device": device["name"], "passedTests": summary["passedTests"],
                    "screenshots": {image.name: digest(image) for image in images}}
                save()
            finally:
                subprocess.run(["xcrun", "simctl", "shutdown", udid], check=False)
                run("xcrun", "simctl", "delete", udid)
        # Compile the distinct physical-device architecture. Signing remains an owner step.
        run(*base, "-configuration", "Release", "-destination", "generic/platform=iOS",
            "CODE_SIGNING_ALLOWED=NO", "build")
        unsigned = work / "Build/Build/Products/Release-iphoneos/App.app"
        receipt["unsignedDeviceBinarySha256"] = digest(unsigned / info["CFBundleExecutable"])
        save()
    print(f"Xcode compile and iPhone/iPad simulator checks passed. Receipts in {evidence}")


if __name__ == "__main__":
    main()
