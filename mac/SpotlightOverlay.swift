import Cocoa
import CoreGraphics
import ApplicationServices
import ScreenCaptureKit
import Foundation

// MARK: - 指令與狀態資料模型

enum EffectMode: String, Codable {
    case spotlight
    case squarelight
    case magnify
    case laser
    case annotate
}

struct CommandMessage: Codable {
    let type: String
    let mode: String?
    let x: Double?
    let y: Double?
    let size: Double?
    let zoom: Double?
    let active: Bool?
    let enabled: Bool?
    let key: String?
    let seconds: Int?
    let large: Bool?
    let action: String?
    let color: String?
    let screenIndex: Int?
}

struct StatusMessage: Codable {
    let event: String
    let accessibility: Bool
    let screenRecording: Bool
    let screenCount: Int
    let currentScreen: Int
    let mode: String
    let active: Bool
    let blackout: Bool
    let timerRunning: Bool
    let timerRemaining: Int
    let timerLarge: Bool
    let message: String?
}

// MARK: - 工具函式

func clamp(_ value: Double, min minVal: Double, max maxVal: Double) -> Double {
    return Swift.max(minVal, Swift.min(maxVal, value))
}

func emitJSON<T: Encodable>(_ payload: T) {
    let encoder = JSONEncoder()
    guard let data = try? encoder.encode(payload),
          let str = String(data: data, encoding: .utf8) else {
        return
    }
    print(str)
    fflush(stdout)
}

func colorFromHex(_ hex: String?, fallback: NSColor) -> NSColor {
    guard var cleaned = hex?.trimmingCharacters(in: .whitespacesAndNewlines) else {
        return fallback
    }
    if cleaned.hasPrefix("#") { cleaned.removeFirst() }
    guard cleaned.count == 6, let val = UInt32(cleaned, radix: 16) else {
        return fallback
    }
    let r = CGFloat((val >> 16) & 0xFF) / 255.0
    let g = CGFloat((val >> 8) & 0xFF) / 255.0
    let b = CGFloat(val & 0xFF) / 255.0
    return NSColor(calibratedRed: r, green: g, blue: b, alpha: 1.0)
}

func quartzPoint(
    nx: Double,
    ny: Double,
    screenFrame: NSRect,
    primaryScreenHeight: CGFloat
) -> CGPoint {
    let cx = clamp(nx, min: 0.0, max: 1.0)
    let cy = clamp(ny, min: 0.0, max: 1.0)
    let appKitX = screenFrame.origin.x + CGFloat(cx) * screenFrame.width
    let appKitY = screenFrame.origin.y + CGFloat(1.0 - cy) * screenFrame.height
    return CGPoint(x: appKitX, y: primaryScreenHeight - appKitY)
}

// MARK: - 浮層狀態

struct DrawStroke {
    var points: [CGPoint] // 歸一化座標 (0..1, 左上為原點)
    var color: NSColor
}

final class OverlayState {
    var mode: EffectMode = .spotlight
    var x: Double = 0.5
    var y: Double = 0.5
    var radius: Double = 140.0       // 60..320 pt
    var zoom: Double = 2.0           // 1.5..3.0 x
    var active: Bool = false
    var blackout: Bool = false

    // 雷射軌跡 (歸一化座標)
    var laserTrail: [CGPoint] = []
    let maxTrailPoints = 12

    // 畫筆
    var strokes: [DrawStroke] = []
    var currentStroke: DrawStroke? = nil
    var drawColor: NSColor = NSColor(calibratedRed: 0.98, green: 0.36, blue: 0.12, alpha: 1.0)

    // 倒數計時
    var timerTotal: Int = 0
    var timerRemaining: Int = 0
    var timerRunning: Bool = false
    var timerLarge: Bool = false
    var timerFinishedAt: Date? = nil

    // 放大鏡快取影像
    var capturedImage: CGImage? = nil
    var captureDisplayScale: CGFloat = 2.0
    var hasScreenPermission: Bool = false
    var captureWarning: String? = nil

    // 螢幕索引
    var screenIndex: Int = 0

    func updatePosition(nx: Double, ny: Double) {
        x = clamp(nx, min: 0.0, max: 1.0)
        y = clamp(ny, min: 0.0, max: 1.0)
        if mode == .laser && active {
            laserTrail.append(CGPoint(x: x, y: y))
            if laserTrail.count > maxTrailPoints {
                laserTrail.removeFirst(laserTrail.count - maxTrailPoints)
            }
        }
    }

    func setMode(_ newMode: EffectMode) {
        if mode != newMode {
            mode = newMode
            laserTrail.removeAll()
        }
    }

    func clearAllEffects() {
        active = false
        blackout = false
        laserTrail.removeAll()
        strokes.removeAll()
        currentStroke = nil
        stopTimer()
    }

    func startTimer(seconds: Int, large: Bool?) {
        let clamped = max(0, min(seconds, 7200))
        if clamped == 0 {
            stopTimer()
            return
        }
        timerTotal = clamped
        timerRemaining = clamped
        timerRunning = true
        timerFinishedAt = nil
        if let large = large {
            timerLarge = large
        }
    }

    func stopTimer() {
        timerTotal = 0
        timerRemaining = 0
        timerRunning = false
        timerFinishedAt = nil
    }
}

// MARK: - 系統鍵盤滑鼠輸入控制

final class InputController {
    private static let inputQueue = DispatchQueue(label: "cloud.autolab.spotlight.input")

    static func hasAccessibilityPermission() -> Bool {
        return AXIsProcessTrusted()
    }

    static func sendKey(keyCode: CGKeyCode, flags: CGEventFlags = []) {
        let source = CGEventSource(stateID: .combinedSessionState)
        guard let down = CGEvent(keyboardEventSource: source, virtualKey: keyCode, keyDown: true),
              let up = CGEvent(keyboardEventSource: source, virtualKey: keyCode, keyDown: false) else {
            return
        }
        // 無論 flags 是否為空，皆明確指定，避免殘留修飾鍵
        down.flags = flags
        up.flags = flags
        inputQueue.async {
            down.post(tap: .cghidEventTap)
            usleep(20000)
            up.post(tap: .cghidEventTap)
        }
    }

    static func handleKeyCommand(_ keyName: String) {
        switch keyName.lowercased() {
        case "next", "right":
            sendKey(keyCode: 124) // Right Arrow
        case "prev", "left":
            sendKey(keyCode: 123) // Left Arrow
        case "up":
            sendKey(keyCode: 126)
        case "down":
            sendKey(keyCode: 125)
        case "space":
            sendKey(keyCode: 49)
        case "esc", "escape":
            sendKey(keyCode: 53)
        case "switch_app", "cmd_tab":
            sendKey(keyCode: 48, flags: .maskCommand) // Cmd+Tab
        case "b":
            sendKey(keyCode: 11)
        default:
            break
        }
    }

    static func leftClick(nx: Double, ny: Double, on screen: NSScreen) {
        let primaryHeight = NSScreen.screens.first?.frame.height ?? screen.frame.height
        let pt = quartzPoint(nx: nx, ny: ny, screenFrame: screen.frame, primaryScreenHeight: primaryHeight)
        guard let source = CGEventSource(stateID: .hidSystemState),
              let move = CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: pt, mouseButton: .left),
              let down = CGEvent(mouseEventSource: source, mouseType: .leftMouseDown, mouseCursorPosition: pt, mouseButton: .left),
              let up = CGEvent(mouseEventSource: source, mouseType: .leftMouseUp, mouseCursorPosition: pt, mouseButton: .left) else {
            return
        }
        move.post(tap: .cghidEventTap)
        usleep(12000)
        down.post(tap: .cghidEventTap)
        usleep(18000)
        up.post(tap: .cghidEventTap)
    }
}

// MARK: - 浮層視窗與繪製

final class OverlayWindow: NSWindow {
    init(screen: NSScreen) {
        super.init(
            contentRect: screen.frame,
            styleMask: .borderless,
            backing: .buffered,
            defer: false
        )
        self.isOpaque = false
        self.backgroundColor = .clear
        self.hasShadow = false
        self.ignoresMouseEvents = true
        self.level = .screenSaver
        self.collectionBehavior = [
            .canJoinAllSpaces,
            .fullScreenAuxiliary,
            .stationary,
            .ignoresCycle
        ]
        self.isReleasedWhenClosed = false
        self.animationBehavior = .none
        self.setFrame(screen.frame, display: true)
    }

    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

final class OverlayView: NSView {
    let state: OverlayState

    init(frame: NSRect, state: OverlayState) {
        self.state = state
        super.init(frame: frame)
        self.wantsLayer = true
        self.layer?.backgroundColor = NSColor.clear.cgColor
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    private func toViewPoint(nx: Double, ny: Double) -> CGPoint {
        return CGPoint(
            x: CGFloat(nx) * bounds.width,
            y: CGFloat(1.0 - ny) * bounds.height
        )
    }

    private func toViewPoint(_ normalized: CGPoint) -> CGPoint {
        return CGPoint(
            x: normalized.x * bounds.width,
            y: (1.0 - normalized.y) * bounds.height
        )
    }

    override func draw(_ dirtyRect: NSRect) {
        guard let ctx = NSGraphicsContext.current?.cgContext else { return }
        ctx.clear(bounds)

        // 1. 畫筆痕跡（在暗幕下也能保留，但放在聚光燈之上讓標註清楚可見）
        if !state.blackout {
            drawSpotlightOrEffect(in: ctx)
            drawAnnotations(in: ctx)
        }

        // 2. 黑屏模式（獨立覆蓋層）
        if state.blackout {
            drawBlackout(in: ctx)
        }

        // 3. 實作倒數計時器（即使黑屏也顯示，方便控場）
        if state.timerTotal > 0 {
            drawTimer(in: ctx)
        }
    }

    private func drawSpotlightOrEffect(in ctx: CGContext) {
        guard state.active else { return }
        let center = toViewPoint(nx: state.x, ny: state.y)
        let r = CGFloat(clamp(state.radius, min: 60.0, max: 320.0))

        switch state.mode {
        case .spotlight:
            drawSpotlight(in: ctx, center: center, radius: r)
        case .squarelight:
            drawSquarelight(in: ctx, center: center, radius: r)
        case .magnify:
            drawMagnifier(in: ctx, center: center, radius: r)
        case .laser:
            drawLaser(in: ctx, center: center)
        case .annotate:
            drawAnnotateCursor(in: ctx, center: center)
        }
    }

    private func drawSpotlight(in ctx: CGContext, center: CGPoint, radius: CGFloat) {
        ctx.saveGState()

        let holeRect = CGRect(x: center.x - radius, y: center.y - radius, width: radius * 2, height: radius * 2)
        let path = CGMutablePath()
        path.addRect(bounds)
        path.addEllipse(in: holeRect)
        ctx.addPath(path)
        ctx.setFillColor(NSColor(calibratedRed: 0.02, green: 0.03, blue: 0.06, alpha: 0.68).cgColor)
        ctx.fillPath(using: .evenOdd)

        // 柔邊內陰影光暈
        let haloSteps: [(CGFloat, CGFloat)] = [
            (10, 0.14),
            (5, 0.24),
            (2, 0.42)
        ]
        for (expand, alpha) in haloSteps {
            let rect = holeRect.insetBy(dx: -expand, dy: -expand)
            ctx.setStrokeColor(NSColor(calibratedWhite: 1.0, alpha: alpha).cgColor)
            ctx.setLineWidth(expand == 2 ? 2.0 : 4.0)
            ctx.strokeEllipse(in: rect)
        }

        // 細亮白光環
        ctx.setStrokeColor(NSColor(calibratedWhite: 1.0, alpha: 0.9).cgColor)
        ctx.setLineWidth(2.5)
        ctx.strokeEllipse(in: holeRect)

        ctx.restoreGState()
    }

    private func drawSquarelight(in ctx: CGContext, center: CGPoint, radius: CGFloat) {
        ctx.saveGState()

        let w = min(bounds.width - 24, radius * 2.6)
        let h = min(bounds.height - 24, radius * 1.45)
        let x = max(12, min(bounds.width - w - 12, center.x - w / 2))
        let y = max(12, min(bounds.height - h - 12, center.y - h / 2))
        let boxRect = CGRect(x: x, y: y, width: w, height: h)
        let cornerRadius: CGFloat = 16.0

        let path = CGMutablePath()
        path.addRect(bounds)
        path.addRoundedRect(in: boxRect, cornerWidth: cornerRadius, cornerHeight: cornerRadius)
        ctx.addPath(path)
        ctx.setFillColor(NSColor(calibratedRed: 0.02, green: 0.03, blue: 0.06, alpha: 0.68).cgColor)
        ctx.fillPath(using: .evenOdd)

        // 外發光
        let glowPath = CGPath(roundedRect: boxRect.insetBy(dx: -3, dy: -3), cornerWidth: cornerRadius + 3, cornerHeight: cornerRadius + 3, transform: nil)
        ctx.addPath(glowPath)
        ctx.setStrokeColor(NSColor(calibratedRed: 0.976, green: 0.451, blue: 0.086, alpha: 0.35).cgColor)
        ctx.setLineWidth(8.0)
        ctx.strokePath()

        // 暖橘高光框 (#F97316)
        let borderPath = CGPath(roundedRect: boxRect, cornerWidth: cornerRadius, cornerHeight: cornerRadius, transform: nil)
        ctx.addPath(borderPath)
        ctx.setStrokeColor(NSColor(calibratedRed: 0.976, green: 0.451, blue: 0.086, alpha: 0.98).cgColor)
        ctx.setLineWidth(3.0)
        ctx.strokePath()

        ctx.restoreGState()
    }

    private func drawMagnifier(in ctx: CGContext, center: CGPoint, radius: CGFloat) {
        ctx.saveGState()

        let lensRect = CGRect(x: center.x - radius, y: center.y - radius, width: radius * 2, height: radius * 2)

        // 淡淡暗幕襯托放大鏡
        let bgPath = CGMutablePath()
        bgPath.addRect(bounds)
        bgPath.addEllipse(in: lensRect)
        ctx.addPath(bgPath)
        ctx.setFillColor(NSColor(calibratedRed: 0.02, green: 0.03, blue: 0.06, alpha: 0.42).cgColor)
        ctx.fillPath(using: .evenOdd)

        // 玻璃陰影
        ctx.saveGState()
        ctx.setShadow(offset: CGSize(width: 0, height: -8), blur: 28, color: NSColor.black.withAlphaComponent(0.65).cgColor)
        ctx.setFillColor(NSColor(calibratedRed: 0.07, green: 0.09, blue: 0.14, alpha: 0.95).cgColor)
        ctx.fillEllipse(in: lensRect)
        ctx.restoreGState()

        // 裁切圓形鏡片區域
        ctx.saveGState()
        ctx.addEllipse(in: lensRect)
        ctx.clip()

        if let img = state.capturedImage, state.hasScreenPermission {
            let zoom = CGFloat(clamp(state.zoom, min: 1.5, max: 3.0))
            let imgW = CGFloat(img.width)
            let imgH = CGFloat(img.height)
            let cropW = (radius * 2.0 / bounds.width) * imgW / zoom
            let cropH = (radius * 2.0 / bounds.height) * imgH / zoom
            let imgCenterX = CGFloat(state.x) * imgW
            let imgCenterY = CGFloat(state.y) * imgH // CGImage 原點在左上角，對應 ny
            var cropRect = CGRect(
                x: imgCenterX - cropW / 2.0,
                y: imgCenterY - cropH / 2.0,
                width: cropW,
                height: cropH
            )
            // 邊界限制
            if cropRect.origin.x < 0 { cropRect.origin.x = 0 }
            if cropRect.origin.y < 0 { cropRect.origin.y = 0 }
            if cropRect.maxX > imgW { cropRect.origin.x = max(0, imgW - cropRect.width) }
            if cropRect.maxY > imgH { cropRect.origin.y = max(0, imgH - cropRect.height) }

            if let cropped = img.cropping(to: cropRect.integral) {
                ctx.interpolationQuality = .high
                ctx.draw(cropped, in: lensRect)
            }
        } else {
            // 未授權螢幕錄製或尚無快取時，顯示清楚繁中指引
            ctx.setFillColor(NSColor(calibratedRed: 0.08, green: 0.11, blue: 0.18, alpha: 0.96).cgColor)
            ctx.fill(lensRect)

            let message = state.hasScreenPermission
                ? "正在擷取畫面...\n請稍候"
                : "請先授權「螢幕錄製」\n\n系統設定 → 隱私權與安全性\n→ 螢幕與系統音訊錄製\n允許 SpotlightOverlay"
            let paragraph = NSMutableParagraphStyle()
            paragraph.alignment = .center
            paragraph.lineSpacing = 4
            let attrs: [NSAttributedString.Key: Any] = [
                .font: NSFont.systemFont(ofSize: max(13, min(16, radius * 0.11)), weight: .semibold),
                .foregroundColor: NSColor.white,
                .paragraphStyle: paragraph
            ]
            let attrStr = NSAttributedString(string: message, attributes: attrs)
            let textSize = attrStr.boundingRect(
                with: CGSize(width: radius * 1.6, height: radius * 1.6),
                options: [.usesLineFragmentOrigin, .usesFontLeading]
            )
            let textRect = CGRect(
                x: center.x - textSize.width / 2,
                y: center.y - textSize.height / 2,
                width: textSize.width,
                height: textSize.height
            )
            attrStr.draw(in: textRect)
        }

        // 鏡片內緣微光
        ctx.setStrokeColor(NSColor.white.withAlphaComponent(0.28).cgColor)
        ctx.setLineWidth(4.0)
        ctx.strokeEllipse(in: lensRect.insetBy(dx: 2, dy: 2))
        ctx.restoreGState()

        // 鏡框外環
        ctx.setStrokeColor(NSColor(calibratedRed: 0.976, green: 0.451, blue: 0.086, alpha: 0.92).cgColor)
        ctx.setLineWidth(3.5)
        ctx.strokeEllipse(in: lensRect)

        // 倍率膠囊標籤
        let badgeText = String(format: "%.1fx", clamp(state.zoom, min: 1.5, max: 3.0))
        let badgeAttrs: [NSAttributedString.Key: Any] = [
            .font: NSFont.monospacedDigitSystemFont(ofSize: 13, weight: .bold),
            .foregroundColor: NSColor.white
        ]
        let badgeStr = NSAttributedString(string: badgeText, attributes: badgeAttrs)
        let bSize = badgeStr.size()
        let badgeRect = CGRect(
            x: center.x - (bSize.width + 16) / 2,
            y: max(12, lensRect.minY - 30),
            width: bSize.width + 16,
            height: 24
        )
        let badgePath = CGPath(roundedRect: badgeRect, cornerWidth: 12, cornerHeight: 12, transform: nil)
        ctx.addPath(badgePath)
        ctx.setFillColor(NSColor(calibratedRed: 0.976, green: 0.451, blue: 0.086, alpha: 0.95).cgColor)
        ctx.fillPath()
        badgeStr.draw(at: CGPoint(x: badgeRect.minX + 8, y: badgeRect.minY + (badgeRect.height - bSize.height) / 2))

        ctx.restoreGState()
    }

    private func drawLaser(in ctx: CGContext, center: CGPoint) {
        ctx.saveGState()

        // 漸隱拖尾
        if state.laserTrail.count >= 2 {
            for i in 1..<state.laserTrail.count {
                let p0 = toViewPoint(state.laserTrail[i - 1])
                let p1 = toViewPoint(state.laserTrail[i])
                let ratio = CGFloat(i) / CGFloat(state.laserTrail.count)
                ctx.setStrokeColor(NSColor(calibratedRed: 1.0, green: 0.24, blue: 0.14, alpha: ratio * 0.55).cgColor)
                ctx.setLineWidth(2.0 + ratio * 6.0)
                ctx.setLineCap(.round)
                ctx.move(to: p0)
                ctx.addLine(to: p1)
                ctx.strokePath()
            }
        }

        // 雷射外光暈
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        let glowColors = [
            NSColor(calibratedRed: 1.0, green: 0.22, blue: 0.10, alpha: 0.95).cgColor,
            NSColor(calibratedRed: 1.0, green: 0.35, blue: 0.08, alpha: 0.42).cgColor,
            NSColor(calibratedRed: 1.0, green: 0.35, blue: 0.08, alpha: 0.0).cgColor
        ] as CFArray
        let locations: [CGFloat] = [0.0, 0.42, 1.0]
        if let gradient = CGGradient(colorsSpace: colorSpace, colors: glowColors, locations: locations) {
            ctx.drawRadialGradient(
                gradient,
                startCenter: center,
                startRadius: 2,
                endCenter: center,
                endRadius: 34,
                options: []
            )
        }

        // 紅橘內環
        let dotR: CGFloat = 9.0
        ctx.setFillColor(NSColor(calibratedRed: 1.0, green: 0.20, blue: 0.12, alpha: 1.0).cgColor)
        ctx.fillEllipse(in: CGRect(x: center.x - dotR, y: center.y - dotR, width: dotR * 2, height: dotR * 2))

        // 白芯
        let coreR: CGFloat = 4.5
        ctx.setFillColor(NSColor.white.cgColor)
        ctx.fillEllipse(in: CGRect(x: center.x - coreR, y: center.y - coreR, width: coreR * 2, height: coreR * 2))

        ctx.restoreGState()
    }

    private func drawAnnotateCursor(in ctx: CGContext, center: CGPoint) {
        ctx.saveGState()
        let r: CGFloat = 7.0
        ctx.setFillColor(state.drawColor.withAlphaComponent(0.95).cgColor)
        ctx.fillEllipse(in: CGRect(x: center.x - r, y: center.y - r, width: r * 2, height: r * 2))
        ctx.setStrokeColor(NSColor.white.cgColor)
        ctx.setLineWidth(2.0)
        ctx.strokeEllipse(in: CGRect(x: center.x - r, y: center.y - r, width: r * 2, height: r * 2))
        ctx.restoreGState()
    }

    private func drawAnnotations(in ctx: CGContext) {
        var allStrokes = state.strokes
        if let current = state.currentStroke, !current.points.isEmpty {
            allStrokes.append(current)
        }
        guard !allStrokes.isEmpty else { return }

        ctx.saveGState()
        ctx.setLineCap(.round)
        ctx.setLineJoin(.round)

        for stroke in allStrokes {
            guard !stroke.points.isEmpty else { continue }
            let path = CGMutablePath()
            let first = toViewPoint(stroke.points[0])
            path.move(to: first)
            if stroke.points.count == 1 {
                path.addLine(to: CGPoint(x: first.x + 0.5, y: first.y + 0.5))
            } else {
                for i in 1..<stroke.points.count {
                    let prev = toViewPoint(stroke.points[i - 1])
                    let curr = toViewPoint(stroke.points[i])
                    let mid = CGPoint(x: (prev.x + curr.x) / 2, y: (prev.y + curr.y) / 2)
                    path.addQuadCurve(to: mid, control: prev)
                }
                path.addLine(to: toViewPoint(stroke.points.last!))
            }

            // 深色微外框，確保白底簡報也清晰
            ctx.addPath(path)
            ctx.setStrokeColor(NSColor.black.withAlphaComponent(0.45).cgColor)
            ctx.setLineWidth(9.0)
            ctx.strokePath()

            // 主線條
            ctx.addPath(path)
            ctx.setStrokeColor(stroke.color.cgColor)
            ctx.setLineWidth(5.5)
            ctx.strokePath()
        }

        ctx.restoreGState()
    }

    private func drawBlackout(in ctx: CGContext) {
        ctx.saveGState()
        ctx.setFillColor(NSColor(calibratedRed: 5/255.0, green: 7/255.0, blue: 11/255.0, alpha: 0.96).cgColor)
        ctx.fill(bounds)

        let hint = "黑屏模式 • 手機或按 ESC 解除"
        let attrs: [NSAttributedString.Key: Any] = [
            .font: NSFont.systemFont(ofSize: 13, weight: .medium),
            .foregroundColor: NSColor.white.withAlphaComponent(0.32)
        ]
        let str = NSAttributedString(string: hint, attributes: attrs)
        let size = str.size()
        str.draw(at: CGPoint(x: bounds.width - size.width - 28, y: 24))
        ctx.restoreGState()
    }

    private func drawTimer(in ctx: CGContext) {
        ctx.saveGState()

        let remaining = max(0, state.timerRemaining)
        let mins = remaining / 60
        let secs = remaining % 60
        let isFinished = remaining == 0
        let isWarning = remaining > 0 && remaining <= 60
        let progress = state.timerTotal > 0 ? CGFloat(remaining) / CGFloat(state.timerTotal) : 0

        let accent = isFinished
            ? NSColor(calibratedRed: 0.94, green: 0.27, blue: 0.27, alpha: 1.0)
            : (isWarning
                ? NSColor(calibratedRed: 0.976, green: 0.451, blue: 0.086, alpha: 1.0)
                : NSColor(calibratedRed: 0.98, green: 0.62, blue: 0.22, alpha: 1.0))

        let cardW: CGFloat = state.timerLarge ? min(bounds.width * 0.56, 560) : 256
        let cardH: CGFloat = state.timerLarge ? min(bounds.height * 0.34, 260) : 108
        let cardX: CGFloat = state.timerLarge ? (bounds.width - cardW) / 2 : bounds.width - cardW - 28
        let cardY: CGFloat = state.timerLarge ? (bounds.height - cardH) / 2 : bounds.height - cardH - 44
        let cardRect = CGRect(x: cardX, y: cardY, width: cardW, height: cardH)
        let cornerR: CGFloat = state.timerLarge ? 28 : 20

        // 陰影與卡片底色
        ctx.saveGState()
        ctx.setShadow(offset: CGSize(width: 0, height: -8), blur: 26, color: NSColor.black.withAlphaComponent(0.55).cgColor)
        let bgPath = CGPath(roundedRect: cardRect, cornerWidth: cornerR, cornerHeight: cornerR, transform: nil)
        ctx.addPath(bgPath)
        ctx.setFillColor(NSColor(calibratedRed: 0.05, green: 0.07, blue: 0.12, alpha: 0.88).cgColor)
        ctx.fillPath()
        ctx.restoreGState()

        // 外框
        let borderPath = CGPath(roundedRect: cardRect, cornerWidth: cornerR, cornerHeight: cornerR, transform: nil)
        ctx.addPath(borderPath)
        ctx.setStrokeColor(accent.withAlphaComponent(isWarning || isFinished ? 0.9 : 0.45).cgColor)
        ctx.setLineWidth(state.timerLarge ? 3.0 : 1.8)
        ctx.strokePath()

        // 標題
        let titleText = isFinished ? "實作結束" : "實作倒數"
        let titleAttrs: [NSAttributedString.Key: Any] = [
            .font: NSFont.systemFont(ofSize: state.timerLarge ? 26 : 13, weight: .semibold),
            .foregroundColor: NSColor.white.withAlphaComponent(0.76)
        ]
        let titleStr = NSAttributedString(string: titleText, attributes: titleAttrs)
        let tSize = titleStr.size()
        titleStr.draw(at: CGPoint(
            x: state.timerLarge ? cardRect.midX - tSize.width / 2 : cardRect.minX + 20,
            y: state.timerLarge ? cardRect.maxY - tSize.height - 32 : cardRect.maxY - tSize.height - 14
        ))

        // 時間文字
        let timeText = isFinished ? "時間到！" : String(format: "%02d:%02d", mins, secs)
        let timeAttrs: [NSAttributedString.Key: Any] = [
            .font: NSFont.monospacedDigitSystemFont(ofSize: state.timerLarge ? 92 : 44, weight: .bold),
            .foregroundColor: isFinished || isWarning ? accent : NSColor.white
        ]
        let timeStr = NSAttributedString(string: timeText, attributes: timeAttrs)
        let mSize = timeStr.size()
        timeStr.draw(at: CGPoint(
            x: state.timerLarge ? cardRect.midX - mSize.width / 2 : cardRect.minX + 20,
            y: state.timerLarge ? cardRect.midY - mSize.height / 2 - 4 : cardRect.minY + 24
        ))

        // 進度條
        let barH: CGFloat = state.timerLarge ? 10 : 5
        let barPad: CGFloat = state.timerLarge ? 40 : 20
        let barRect = CGRect(
            x: cardRect.minX + barPad,
            y: cardRect.minY + (state.timerLarge ? 28 : 13),
            width: cardRect.width - barPad * 2,
            height: barH
        )
        let trackPath = CGPath(roundedRect: barRect, cornerWidth: barH / 2, cornerHeight: barH / 2, transform: nil)
        ctx.addPath(trackPath)
        ctx.setFillColor(NSColor.white.withAlphaComponent(0.14).cgColor)
        ctx.fillPath()

        if progress > 0 {
            let fillRect = CGRect(x: barRect.minX, y: barRect.minY, width: max(barH, barRect.width * progress), height: barH)
            let fillPath = CGPath(roundedRect: fillRect, cornerWidth: barH / 2, cornerHeight: barH / 2, transform: nil)
            ctx.addPath(fillPath)
            ctx.setFillColor(accent.cgColor)
            ctx.fillPath()
        }

        ctx.restoreGState()
    }
}

// MARK: - AppDelegate

final class AppDelegate: NSObject, NSApplicationDelegate {
    let state = OverlayState()
    var window: OverlayWindow!
    var overlayView: OverlayView!
    var statusItem: NSStatusItem?
    var statusInfoItem: NSMenuItem?
    var timerTicker: Timer?
    var captureTicker: Timer?
    var isCapturing = false
    var pairURL: String = "http://127.0.0.1:8765/pair"

    func applicationDidFinishLaunching(_ notification: Notification) {
        if let envPair = ProcessInfo.processInfo.environment["PAIR_URL"], !envPair.isEmpty {
            pairURL = envPair
        }
        let args = CommandLine.arguments
        if let idx = args.firstIndex(of: "--pair-url"), idx + 1 < args.count {
            pairURL = args[idx + 1]
        }

        state.hasScreenPermission = CGPreflightScreenCaptureAccess()

        let screen = currentScreen()
        window = OverlayWindow(screen: screen)
        overlayView = OverlayView(frame: NSRect(origin: .zero, size: screen.frame.size), state: state)
        window.contentView = overlayView
        window.orderFrontRegardless()

        setupMenuBar()
        setupTimerTicker()
        setupScreenObserver()
        startStdinReader()

        emitStatus(event: "ready", message: "Mac 浮層已啟動")
    }

    private func currentScreen() -> NSScreen {
        let screens = NSScreen.screens
        guard !screens.isEmpty else { return NSScreen.main! }
        if state.screenIndex >= screens.count {
            state.screenIndex = 0
        }
        return screens[state.screenIndex]
    }

    private func moveToScreen(index: Int) {
        let screens = NSScreen.screens
        guard !screens.isEmpty else { return }
        state.screenIndex = ((index % screens.count) + screens.count) % screens.count
        let screen = screens[state.screenIndex]
        window.setFrame(screen.frame, display: true)
        overlayView.frame = NSRect(origin: .zero, size: screen.frame.size)
        overlayView.needsDisplay = true
        if state.mode == .magnify && state.active {
            triggerScreenCapture()
        }
        updateMenuInfo()
        emitStatus(event: "status", message: "已切換至螢幕 \(state.screenIndex + 1)/\(screens.count)")
    }

    private func setupScreenObserver() {
        NotificationCenter.default.addObserver(
            forName: NSApplication.didChangeScreenParametersNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            guard let self = self else { return }
            let screen = self.currentScreen()
            self.window.setFrame(screen.frame, display: true)
            self.overlayView.frame = NSRect(origin: .zero, size: screen.frame.size)
            self.overlayView.needsDisplay = true
            self.updateMenuInfo()
            self.emitStatus(event: "status", message: "螢幕配置已更新")
        }
    }

    private func setupMenuBar() {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        if let button = statusItem?.button {
            button.title = "🔦"
            button.toolTip = "iPhone 簡報聚光燈遙控器"
        }

        let menu = NSMenu()
        let info = NSMenuItem(title: "聚光燈浮層運行中", action: nil, keyEquivalent: "")
        info.isEnabled = false
        statusInfoItem = info
        menu.addItem(info)
        menu.addItem(NSMenuItem.separator())

        let pairItem = NSMenuItem(title: "開啟配對 QR Code 頁", action: #selector(openPairPage), keyEquivalent: "")
        pairItem.target = self
        menu.addItem(pairItem)

        let nextScreenItem = NSMenuItem(title: "切換投影螢幕", action: #selector(menuNextScreen), keyEquivalent: "")
        nextScreenItem.target = self
        menu.addItem(nextScreenItem)

        let clearItem = NSMenuItem(title: "清除全部特效", action: #selector(menuClearAll), keyEquivalent: "")
        clearItem.target = self
        menu.addItem(clearItem)

        menu.addItem(NSMenuItem.separator())

        let accItem = NSMenuItem(title: "開啟權限設定：輔助使用", action: #selector(openAccessibilitySettings), keyEquivalent: "")
        accItem.target = self
        menu.addItem(accItem)

        let scrItem = NSMenuItem(title: "開啟權限設定：螢幕錄製", action: #selector(openScreenRecordingSettings), keyEquivalent: "")
        scrItem.target = self
        menu.addItem(scrItem)

        menu.addItem(NSMenuItem.separator())

        let quitItem = NSMenuItem(title: "結束聚光燈遙控器", action: #selector(quitApp), keyEquivalent: "q")
        quitItem.target = self
        menu.addItem(quitItem)

        statusItem?.menu = menu
        updateMenuInfo()
    }

    private func updateMenuInfo() {
        let count = max(1, NSScreen.screens.count)
        let acc = InputController.hasAccessibilityPermission() ? "✓" : "未授權"
        let scr = CGPreflightScreenCaptureAccess() ? "✓" : "未授權"
        statusInfoItem?.title = "螢幕 \(state.screenIndex + 1)/\(count) | 輔助 \(acc) | 錄製 \(scr)"
    }

    @objc private func openPairPage() {
        if let url = URL(string: pairURL) {
            NSWorkspace.shared.open(url)
        }
    }

    @objc private func menuNextScreen() {
        moveToScreen(index: state.screenIndex + 1)
    }

    @objc private func menuClearAll() {
        state.clearAllEffects()
        overlayView.needsDisplay = true
        emitStatus(event: "status", message: "已清除全部特效")
    }

    @objc private func openAccessibilitySettings() {
        if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility") {
            NSWorkspace.shared.open(url)
        }
    }

    @objc private func openScreenRecordingSettings() {
        _ = CGRequestScreenCaptureAccess()
        if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture") {
            NSWorkspace.shared.open(url)
        }
    }

    @objc private func quitApp() {
        NSApp.terminate(nil)
    }

    private func setupTimerTicker() {
        timerTicker = Timer.scheduledTimer(withTimeInterval: 1.0, repeats: true) { [weak self] _ in
            guard let self = self else { return }
            if self.state.timerRunning && self.state.timerTotal > 0 {
                if self.state.timerRemaining > 0 {
                    self.state.timerRemaining -= 1
                    if self.state.timerRemaining == 0 {
                        self.state.timerRunning = false
                        self.state.timerFinishedAt = Date()
                    }
                    self.overlayView.needsDisplay = true
                    self.emitStatus(event: "timer", message: nil)
                }
            } else if let finishedAt = self.state.timerFinishedAt, Date().timeIntervalSince(finishedAt) > 15.0 {
                // 歸零 15 秒後自動淡出收起，避免擋住簡報
                self.state.stopTimer()
                self.overlayView.needsDisplay = true
                self.emitStatus(event: "timer", message: nil)
            }
        }
    }

    private func startCaptureLoopIfNeeded() {
        guard captureTicker == nil else { return }
        captureTicker = Timer.scheduledTimer(withTimeInterval: 0.45, repeats: true) { [weak self] _ in
            guard let self = self else { return }
            if self.state.mode == .magnify && self.state.active && !self.state.blackout {
                self.triggerScreenCapture()
            } else {
                self.stopCaptureLoop()
            }
        }
    }

    private func stopCaptureLoop() {
        captureTicker?.invalidate()
        captureTicker = nil
    }

    private func triggerScreenCapture() {
        let permitted = CGPreflightScreenCaptureAccess()
        state.hasScreenPermission = permitted
        guard permitted else {
            overlayView.needsDisplay = true
            return
        }
        guard !isCapturing else { return }
        isCapturing = true

        let targetScreen = currentScreen()
        let targetDisplayID = (targetScreen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value
        let ownWindowID = CGWindowID(window.windowNumber)
        let scale = targetScreen.backingScaleFactor
        let pixelW = Int(targetScreen.frame.width * scale)
        let pixelH = Int(targetScreen.frame.height * scale)

        if #available(macOS 14.0, *) {
            Task { [weak self] in
                guard let self = self else { return }
                defer {
                    DispatchQueue.main.async {
                        self.isCapturing = false
                    }
                }
                do {
                    let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
                    let display = content.displays.first(where: { d in
                        guard let targetDisplayID = targetDisplayID else { return true }
                        return d.displayID == targetDisplayID
                    }) ?? content.displays.first

                    guard let targetDisplay = display else { return }
                    let excluded = content.windows.filter { $0.windowID == ownWindowID }
                    let filter = SCContentFilter(display: targetDisplay, excludingWindows: excluded)

                    let config = SCStreamConfiguration()
                    config.width = max(640, min(pixelW, 3840))
                    config.height = max(360, min(pixelH, 2160))
                    config.showsCursor = false

                    let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
                    DispatchQueue.main.async {
                        self.state.capturedImage = image
                        self.state.captureDisplayScale = scale
                        self.state.captureWarning = nil
                        self.overlayView.needsDisplay = true
                    }
                } catch {
                    DispatchQueue.main.async {
                        self.state.captureWarning = error.localizedDescription
                        self.overlayView.needsDisplay = true
                    }
                }
            }
        } else {
            isCapturing = false
        }
    }

    private func startStdinReader() {
        DispatchQueue.global(qos: .userInteractive).async { [weak self] in
            let decoder = JSONDecoder()
            while let line = readLine(strippingNewline: true) {
                let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
                if trimmed.isEmpty { continue }
                guard let data = trimmed.data(using: .utf8),
                      let cmd = try? decoder.decode(CommandMessage.self, from: data) else {
                    continue
                }
                DispatchQueue.main.async {
                    self?.handleCommand(cmd)
                }
            }
            // stdin 關閉（父程序結束），乾淨退出避免殘留浮層視窗
            DispatchQueue.main.async {
                NSApp.terminate(nil)
            }
        }
    }

    func handleCommand(_ cmd: CommandMessage) {
        switch cmd.type {
        case "mode":
            if let modeStr = cmd.mode, let newMode = EffectMode(rawValue: modeStr) {
                state.setMode(newMode)
                if newMode == .magnify && state.active {
                    triggerScreenCapture()
                    startCaptureLoopIfNeeded()
                } else {
                    stopCaptureLoop()
                }
                overlayView.needsDisplay = true
                emitStatus(event: "status", message: nil)
            }

        case "move":
            if let nx = cmd.x, let ny = cmd.y {
                state.updatePosition(nx: nx, ny: ny)
                overlayView.needsDisplay = true
            }

        case "size":
            if let s = cmd.size {
                state.radius = clamp(s, min: 60.0, max: 320.0)
                overlayView.needsDisplay = true
            }

        case "zoom":
            if let z = cmd.zoom {
                state.zoom = clamp(z, min: 1.5, max: 3.0)
                overlayView.needsDisplay = true
            }

        case "active":
            let nextActive = cmd.active ?? !state.active
            state.active = nextActive
            if !nextActive {
                state.laserTrail.removeAll()
                stopCaptureLoop()
            } else if state.mode == .magnify {
                triggerScreenCapture()
                startCaptureLoopIfNeeded()
            }
            overlayView.needsDisplay = true

        case "blackout":
            state.blackout = cmd.enabled ?? !state.blackout
            overlayView.needsDisplay = true
            emitStatus(event: "status", message: nil)

        case "timer":
            let secs = cmd.seconds ?? 0
            if cmd.action == "toggle_large" {
                state.timerLarge.toggle()
            } else if cmd.action == "stop" || secs == 0 {
                state.stopTimer()
            } else {
                state.startTimer(seconds: secs, large: cmd.large)
            }
            overlayView.needsDisplay = true
            emitStatus(event: "timer", message: nil)

        case "key":
            if let key = cmd.key {
                if key.lowercased() == "esc" && state.blackout {
                    state.blackout = false
                    overlayView.needsDisplay = true
                    emitStatus(event: "status", message: nil)
                }
                InputController.handleKeyCommand(key)
                emitStatus(event: "key_sent", message: key)
            }

        case "click":
            let nx = cmd.x ?? state.x
            let ny = cmd.y ?? state.y
            InputController.leftClick(nx: nx, ny: ny, on: currentScreen())

        case "draw_start":
            state.mode = .annotate
            let nx = clamp(cmd.x ?? state.x, min: 0.0, max: 1.0)
            let ny = clamp(cmd.y ?? state.y, min: 0.0, max: 1.0)
            state.x = nx
            state.y = ny
            let strokeColor = colorFromHex(cmd.color, fallback: state.drawColor)
            state.drawColor = strokeColor
            state.currentStroke = DrawStroke(points: [CGPoint(x: nx, y: ny)], color: strokeColor)
            overlayView.needsDisplay = true

        case "draw_move":
            if let nx = cmd.x, let ny = cmd.y {
                let cx = clamp(nx, min: 0.0, max: 1.0)
                let cy = clamp(ny, min: 0.0, max: 1.0)
                state.x = cx
                state.y = cy
                state.currentStroke?.points.append(CGPoint(x: cx, y: cy))
                overlayView.needsDisplay = true
            }

        case "draw_end":
            if let stroke = state.currentStroke, !stroke.points.isEmpty {
                state.strokes.append(stroke)
            }
            state.currentStroke = nil
            overlayView.needsDisplay = true

        case "draw_undo":
            if !state.strokes.isEmpty {
                state.strokes.removeLast()
                overlayView.needsDisplay = true
            }

        case "draw_clear":
            state.strokes.removeAll()
            state.currentStroke = nil
            overlayView.needsDisplay = true

        case "next_screen":
            if let idx = cmd.screenIndex {
                moveToScreen(index: idx)
            } else {
                moveToScreen(index: state.screenIndex + 1)
            }

        case "reset_all":
            state.clearAllEffects()
            stopCaptureLoop()
            overlayView.needsDisplay = true
            emitStatus(event: "status", message: "已重設")

        case "ping":
            updateMenuInfo()
            emitStatus(event: "pong", message: nil)

        default:
            break
        }
    }

    private func emitStatus(event: String, message: String?) {
        let status = StatusMessage(
            event: event,
            accessibility: InputController.hasAccessibilityPermission(),
            screenRecording: CGPreflightScreenCaptureAccess(),
            screenCount: max(1, NSScreen.screens.count),
            currentScreen: state.screenIndex,
            mode: state.mode.rawValue,
            active: state.active,
            blackout: state.blackout,
            timerRunning: state.timerRunning,
            timerRemaining: state.timerRemaining,
            timerLarge: state.timerLarge,
            message: message
        )
        emitJSON(status)
    }
}

// MARK: - 自我測試 (--self-test)

func runSelfTest() -> Int32 {
    let decoder = JSONDecoder()
    let testLines = [
        #"{"type":"mode","mode":"spotlight"}"#,
        #"{"type":"move","x":1.5,"y":-0.2}"#,
        #"{"type":"size","size":500}"#,
        #"{"type":"zoom","zoom":4.2}"#,
        #"{"type":"active","active":true}"#,
        ##"{"type":"draw_start","x":0.2,"y":0.3,"color":"#F97316"}"##,
        #"{"type":"draw_move","x":0.4,"y":0.5}"#,
        #"{"type":"draw_end"}"#,
        #"{"type":"timer","seconds":300,"large":false}"#,
        #"{"type":"blackout","enabled":true}"#
    ]

    let state = OverlayState()
    for line in testLines {
        guard let data = line.data(using: .utf8),
              let cmd = try? decoder.decode(CommandMessage.self, from: data) else {
            fputs("Self-test JSON decode failed: \(line)\n", stderr)
            return 1
        }
        switch cmd.type {
        case "mode":
            if let m = cmd.mode, let mode = EffectMode(rawValue: m) { state.setMode(mode) }
        case "move":
            if let x = cmd.x, let y = cmd.y { state.updatePosition(nx: x, ny: y) }
        case "size":
            if let s = cmd.size { state.radius = clamp(s, min: 60, max: 320) }
        case "zoom":
            if let z = cmd.zoom { state.zoom = clamp(z, min: 1.5, max: 3.0) }
        case "active":
            state.active = cmd.active ?? false
        case "draw_start":
            state.currentStroke = DrawStroke(points: [CGPoint(x: cmd.x ?? 0, y: cmd.y ?? 0)], color: state.drawColor)
        case "draw_move":
            state.currentStroke?.points.append(CGPoint(x: cmd.x ?? 0, y: cmd.y ?? 0))
        case "draw_end":
            if let s = state.currentStroke { state.strokes.append(s); state.currentStroke = nil }
        case "timer":
            state.startTimer(seconds: cmd.seconds ?? 0, large: cmd.large)
        case "blackout":
            state.blackout = cmd.enabled ?? false
        default:
            break
        }
    }

    assert(state.x == 1.0 && state.y == 0.0, "座標邊界裁切失敗")
    assert(state.radius == 320.0, "半徑上限裁切失敗")
    assert(state.zoom == 3.0, "倍率上限裁切失敗")
    assert(state.strokes.count == 1 && state.strokes[0].points.count == 2, "畫筆筆畫狀態錯誤")
    assert(state.timerRemaining == 300 && state.timerRunning, "倒數計時狀態錯誤")
    assert(state.blackout, "黑屏狀態錯誤")

    // 驗證 AppKit -> Quartz 座標轉換（含雙螢幕上方延伸）
    let p1 = quartzPoint(nx: 0.0, ny: 0.0, screenFrame: NSRect(x: 0, y: 0, width: 1440, height: 900), primaryScreenHeight: 900)
    assert(abs(p1.x - 0) < 0.01 && abs(p1.y - 0) < 0.01, "主螢幕左上座標錯誤")
    let p2 = quartzPoint(nx: 1.0, ny: 1.0, screenFrame: NSRect(x: 0, y: 0, width: 1440, height: 900), primaryScreenHeight: 900)
    assert(abs(p2.x - 1440) < 0.01 && abs(p2.y - 900) < 0.01, "主螢幕右下座標錯誤")
    let p3 = quartzPoint(nx: 0.5, ny: 0.0, screenFrame: NSRect(x: 0, y: 900, width: 1920, height: 1080), primaryScreenHeight: 900)
    assert(abs(p3.x - 960) < 0.01 && abs(p3.y - (-1080)) < 0.01, "副螢幕上方座標錯誤")

    // 測試復原與清除
    state.strokes.removeLast()
    assert(state.strokes.isEmpty, "畫筆復原失敗")
    state.clearAllEffects()
    assert(!state.active && !state.blackout && !state.timerRunning, "clearAllEffects 失敗")

    let report: [String: Any] = [
        "event": "self_test_ok",
        "accessibility": InputController.hasAccessibilityPermission(),
        "screenRecording": CGPreflightScreenCaptureAccess(),
        "clamping": "pass",
        "coordinates": "pass",
        "strokes": "pass",
        "timer": "pass"
    ]
    if let data = try? JSONSerialization.data(withJSONObject: report),
       let text = String(data: data, encoding: .utf8) {
        print(text)
    }
    return 0
}

// MARK: - 主程式入口

if CommandLine.arguments.contains("--self-test") {
    exit(runSelfTest())
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory) // 不佔 Dock，只顯示在右上選單列
let delegate = AppDelegate()
app.delegate = delegate
app.run()
