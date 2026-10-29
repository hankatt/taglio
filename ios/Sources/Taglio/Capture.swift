#if DEBUG && canImport(UIKit)
import UIKit

/// One accessibility element on screen, as it goes in the note.
struct Element: Encodable {
    /// What it is, from its accessibility traits: button, text, image, header, link and so on.
    let kind: String
    let label: String?
    let value: String?
    let identifier: String?
    /// The class behind it, like `UIButton` or a SwiftUI accessibility node.
    let type: String
    /// x, y, width and height in points, in the window.
    let frame: [Int]

    var rect: CGRect { CGRect(x: frame[0], y: frame[1], width: frame[2], height: frame[3]) }
}

/// One of the app's own views on screen, a UIView subclass from the app
/// rather than from UIKit or SwiftUI, like a custom cell.
struct OwnView: Encodable {
    /// The class with its module, like `MyApp.ProductCell`.
    let type: String
    let frame: [Int]

    var rect: CGRect { CGRect(x: frame[0], y: frame[1], width: frame[2], height: frame[3]) }
}

/// One view controller on the way from the window to the screen on top:
/// the tab bar, each screen in a navigation stack, and anything presented.
struct Step: Encodable {
    let type: String
    /// The screen's title, or for a tab bar controller the selected tab's.
    let title: String?
    /// For a tab bar controller, the selected tab, from 0.
    let tab: Int?
    /// Presented over the screen before it, as a sheet or full screen.
    let presented: Bool?
}

/// The settings that change how the app looks.
struct Environment: Encodable {
    let colorScheme: String
    /// The text size, like `L` (the default) or `AccessibilityXL`.
    let textSize: String
    let language: String?
    let locale: String
    let layoutDirection: String
    let orientation: String
    let reduceMotion: Bool
    let boldText: Bool
}

/// The screen at the moment taglio was triggered: a picture of the key
/// window, every accessibility element in it, the app's own views, the view
/// controllers leading to it and the settings. The picture and the views are
/// taken at once; the elements follow, within two seconds on an iPhone (see
/// AppAccessibility).
@MainActor
final class Capture {
    let image: UIImage
    let screen: String
    let size: CGSize
    let navigation: [Step]
    let environment: Environment
    private let views: [OwnView]
    private(set) var elements: [Element] = []
    private var loading: Task<Void, Never>?

    private init(image: UIImage, window: UIWindow) {
        self.image = image
        screen = Self.screenName(window)
        size = window.bounds.size
        navigation = Self.navigation(window)
        environment = Self.environment(window)
        var views: [OwnView] = []
        Self.collectViews(window, in: window, into: &views)
        self.views = views
    }

    static func take(_ window: UIWindow) -> Capture {
        let format = UIGraphicsImageRendererFormat(for: window.traitCollection)
        let image = UIGraphicsImageRenderer(bounds: window.bounds, format: format).image { _ in
            window.drawHierarchy(in: window.bounds, afterScreenUpdates: false)
        }
        let capture = Capture(image: image, window: window)
        capture.loading = Task {
            capture.elements = await AppAccessibility.read {
                var elements: [Element] = []
                collect(window, in: window, into: &elements, depth: 0)
                return elements
            }
        }
        return capture
    }

    /// Waits until the elements are read.
    func ready() async {
        await loading?.value
    }

    /// The elements that overlap `rect`, smallest first, since the smallest
    /// is usually the one the note is about.
    func elements(in rect: CGRect) -> [Element] {
        elements
            .filter { $0.rect.intersects(rect) }
            .sorted { $0.rect.width * $0.rect.height < $1.rect.width * $1.rect.height }
            .prefix(30)
            .map { $0 }
    }

    /// The app's own views that overlap `rect`, smallest first.
    func views(in rect: CGRect) -> [OwnView] {
        views
            .filter { $0.rect.intersects(rect) }
            .sorted { $0.rect.width * $0.rect.height < $1.rect.width * $1.rect.height }
            .prefix(20)
            .map { $0 }
    }

    /// The whole window as a JPEG, at up to twice its size in points, with
    /// `rect` outlined, so the note shows where on the screen the slice is.
    func screenshot(marking rect: CGRect) -> Data? {
        let format = UIGraphicsImageRendererFormat()
        format.scale = min(2, image.scale)
        format.opaque = true
        let marked = UIGraphicsImageRenderer(size: size, format: format).image { context in
            image.draw(in: CGRect(origin: .zero, size: size))
            UIColor.magenta.setStroke()
            context.cgContext.setLineWidth(3)
            context.cgContext.stroke(rect.insetBy(dx: -1.5, dy: -1.5))
        }
        return marked.jpegData(compressionQuality: 0.8)
    }

    /// The smallest element under a point, for a tap rather than a drag.
    func element(at point: CGPoint) -> Element? {
        elements
            .filter { $0.rect.contains(point) }
            .min { $0.rect.width * $0.rect.height < $1.rect.width * $1.rect.height }
    }

    /// The part of the picture inside `rect`, at the screen's scale.
    func crop(_ rect: CGRect) -> UIImage {
        let scale = image.scale
        let pixels = CGRect(x: rect.minX * scale, y: rect.minY * scale, width: rect.width * scale, height: rect.height * scale).integral
        guard let cg = image.cgImage?.cropping(to: pixels) else { return image }
        return UIImage(cgImage: cg, scale: scale, orientation: .up)
    }

    // Walks the accessibility tree, which SwiftUI and UIKit both build, and
    // which holds the text and identifiers that lead to the code. Where an
    // object has no accessibility children, its subviews are walked instead.
    @MainActor
    private static func collect(_ object: NSObject, in window: UIWindow, into out: inout [Element], depth: Int) {
        guard depth < 80, out.count < 600 else { return }
        if let view = object as? UIView, view.isHidden || view.alpha < 0.01 { return }
        if object.isAccessibilityElement {
            let screenFrame = object.accessibilityFrame
            let frame = window.convert(screenFrame, from: window.screen.coordinateSpace)
            if frame.width > 0, frame.height > 0 {
                out.append(Element(
                    kind: kind(object.accessibilityTraits),
                    label: nonEmpty(object.accessibilityLabel),
                    value: nonEmpty(object.accessibilityValue),
                    identifier: nonEmpty(identifier(of: object)),
                    type: String(describing: type(of: object)),
                    frame: [frame.minX, frame.minY, frame.width, frame.height].map { Int($0.rounded()) }
                ))
            }
            return
        }
        var children: [NSObject] = []
        if let elements = object.accessibilityElements as? [NSObject] {
            children = elements
        } else {
            let count = object.accessibilityElementCount()
            if count != NSNotFound, count > 0 {
                children = (0..<count).compactMap { object.accessibilityElement(at: $0) as? NSObject }
            }
        }
        if children.isEmpty, let view = object as? UIView {
            children = view.subviews
        }
        for child in children {
            collect(child, in: window, into: &out, depth: depth + 1)
        }
    }

    // The accessibility identifier, from the object or, for an element that
    // stands in for a view, from that view.
    private static func identifier(of object: NSObject) -> String? {
        if let view = object as? UIView { return view.accessibilityIdentifier }
        if let identified = object as? UIAccessibilityIdentification { return identified.accessibilityIdentifier }
        return nil
    }

    // Walks the views for the app's own classes: those whose code is in the
    // app's bundle, other than taglio's.
    private static func collectViews(_ view: UIView, in window: UIWindow, into out: inout [OwnView], depth: Int = 0) {
        guard depth < 60, out.count < 300, !view.isHidden, view.alpha >= 0.01 else { return }
        let cls = Swift.type(of: view)
        let name = String(reflecting: cls)
        if Bundle(for: cls).bundlePath.hasPrefix(Bundle.main.bundlePath), !name.hasPrefix("Taglio.") {
            let frame = view.convert(view.bounds, to: window)
            if frame.width > 0, frame.height > 0 {
                out.append(OwnView(type: String(name.prefix(200)), frame: [frame.minX, frame.minY, frame.width, frame.height].map { Int($0.rounded()) }))
            }
        }
        for subview in view.subviews { collectViews(subview, in: window, into: &out, depth: depth + 1) }
    }

    // The view controllers from the window's root to the screen on top: each
    // presented one, and in each, the tab bar's selected tab and every screen
    // in a navigation stack. A SwiftUI TabView or NavigationStack keeps its
    // UIKit controller as a child of a hosting controller, so children are
    // searched for those.
    private static func navigation(_ window: UIWindow) -> [Step] {
        var out: [Step] = []
        var layer = window.rootViewController
        var presented = false
        while let controller = layer, out.count < 30 {
            expand(controller, presented: presented, into: &out)
            layer = controller.presentedViewController
            presented = true
        }
        return out
    }

    private static func expand(_ controller: UIViewController, presented: Bool, into out: inout [Step], depth: Int = 0) {
        guard out.count < 30, depth < 12 else { return }
        let title = nonEmpty(controller.navigationItem.title) ?? nonEmpty(controller.title)
        let type = String(String(describing: Swift.type(of: controller)).prefix(200))
        if let tabs = controller as? UITabBarController {
            // The selected tab's title, which a SwiftUI TabView also sets.
            let tabTitle = nonEmpty(tabs.selectedViewController?.tabBarItem.title) ?? nonEmpty(tabs.tabBar.selectedItem?.title)
            out.append(Step(type: type, title: tabTitle ?? title, tab: tabs.selectedIndex, presented: presented ? true : nil))
            if let selected = tabs.selectedViewController { expand(selected, presented: false, into: &out, depth: depth + 1) }
        } else if let stack = controller as? UINavigationController {
            out.append(Step(type: type, title: nil, tab: nil, presented: presented ? true : nil))
            for screen in stack.viewControllers { expand(screen, presented: false, into: &out, depth: depth + 1) }
        } else {
            out.append(Step(type: type, title: title, tab: nil, presented: presented ? true : nil))
            for container in containers(in: controller) { expand(container, presented: false, into: &out, depth: depth + 1) }
        }
    }

    // The tab bar and navigation controllers among a controller's children,
    // looking through children that are neither.
    private static func containers(in controller: UIViewController, depth: Int = 0) -> [UIViewController] {
        guard depth < 6 else { return [] }
        return controller.children.flatMap { child -> [UIViewController] in
            if child is UITabBarController || child is UINavigationController { return [child] }
            return containers(in: child, depth: depth + 1)
        }
    }

    private static func environment(_ window: UIWindow) -> Environment {
        let traits = window.traitCollection
        let orientation: String
        switch window.windowScene?.interfaceOrientation {
        case .portrait: orientation = "portrait"
        case .portraitUpsideDown: orientation = "portrait upside down"
        case .landscapeLeft: orientation = "landscape left"
        case .landscapeRight: orientation = "landscape right"
        default: orientation = "unknown"
        }
        return Environment(
            colorScheme: traits.userInterfaceStyle == .dark ? "dark" : "light",
            textSize: traits.preferredContentSizeCategory.rawValue.replacingOccurrences(of: "UICTContentSizeCategory", with: ""),
            language: Locale.preferredLanguages.first,
            locale: Locale.current.identifier,
            layoutDirection: traits.layoutDirection == .rightToLeft ? "right to left" : "left to right",
            orientation: orientation,
            reduceMotion: UIAccessibility.isReduceMotionEnabled,
            boldText: UIAccessibility.isBoldTextEnabled
        )
    }

    private static func nonEmpty(_ text: String?) -> String? {
        guard let text, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        return text
    }

    private static func kind(_ traits: UIAccessibilityTraits) -> String {
        let names: [(UIAccessibilityTraits, String)] = [
            (.button, "button"), (.link, "link"), (.header, "header"), (.searchField, "search field"),
            (.image, "image"), (.adjustable, "adjustable"), (.tabBar, "tab bar"), (.staticText, "text")
        ]
        return names.first { traits.contains($0.0) }?.1 ?? "element"
    }

    // The view controller on top, which for a SwiftUI app names the hosting
    // controller and often the root view's type.
    @MainActor
    private static func screenName(_ window: UIWindow) -> String {
        var top = window.rootViewController
        while true {
            if let presented = top?.presentedViewController { top = presented; continue }
            if let nav = top as? UINavigationController, let visible = nav.visibleViewController { top = visible; continue }
            if let tab = top as? UITabBarController, let selected = tab.selectedViewController { top = selected; continue }
            break
        }
        guard let top else { return "unknown" }
        return String(String(describing: type(of: top)).prefix(200))
    }
}
#endif
