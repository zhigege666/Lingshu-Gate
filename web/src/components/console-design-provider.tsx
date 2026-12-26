import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react"
import { ConfigProvider, theme as antTheme, type ThemeConfig } from "antd"
import zhCN from "antd/locale/zh_CN"
import enUS from "antd/locale/en_US"
import { getInitialLocale, saveLocale, type Locale } from "@/i18n"
import { applyTheme, getInitialTheme, type ThemeMode } from "@/theme"

type ConsoleDesign = {
  theme: ThemeMode
  setTheme: (value: ThemeMode) => void
  locale: Locale
  setLocale: (value: Locale) => void
}

const ConsoleDesignContext = createContext<ConsoleDesign | null>(null)

/** CSS owns dimensions; fallbacks support rendering without styles. */
function readConsoleDimensions() {
  const styles = typeof document === "undefined" ? null : getComputedStyle(document.documentElement)
  const value = (name: string, fallback: number) => {
    const parsed = Number.parseFloat(styles?.getPropertyValue(name) ?? "")
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
  }
  return {
    controlHeight: value("--control-height", 36),
    controlHeightSM: value("--control-height-sm", 32),
    controlHeightLG: value("--control-height-lg", 40),
    borderRadius: value("--radius-control", 8),
    panelRadius: value("--radius-panel", 12),
    dialogRadius: value("--radius-dialog", 16),
    fieldGap: value("--field-gap", 16),
    panelPadding: value("--panel-padding", 24),
    cellInline: value("--table-cell-padding-inline", 16),
    cellBlock: value("--table-cell-padding-block", 12),
    cellCompact: value("--table-cell-padding-compact", 8),
  }
}

export function ConsoleDesignProvider({ children, initialLocale }: { children: ReactNode; initialLocale?: Locale }) {
  const [mode, setMode] = useState<ThemeMode>(getInitialTheme)
  const [locale, setLocaleState] = useState<Locale>(() => initialLocale ?? getInitialLocale())
  useEffect(() => { applyTheme(mode) }, [mode])
  useEffect(() => { document.documentElement.lang = locale }, [locale])
  const [dimensions, setDimensions] = useState(readConsoleDimensions)
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return
    const compact = window.matchMedia("(max-width: 720px)")
    const syncDimensions = () => setDimensions(readConsoleDimensions())
    compact.addEventListener("change", syncDimensions)
    return () => compact.removeEventListener("change", syncDimensions)
  }, [])
  const theme = useMemo<ThemeConfig>(() => ({
    algorithm: mode === "dark" ? antTheme.darkAlgorithm : antTheme.defaultAlgorithm,
    token: {
      colorPrimary: mode === "dark" ? "#4f8bff" : "#2452d6",
      colorInfo: mode === "dark" ? "#4f8bff" : "#2452d6",
      colorSuccess: mode === "dark" ? "#34d399" : "#0e7a56",
      colorWarning: mode === "dark" ? "#fbbf24" : "#9a5008",
      colorError: mode === "dark" ? "#fda4af" : "#c22727",
      colorBgBase: mode === "dark" ? "#090d14" : "#f2f4f8",
      colorBgContainer: mode === "dark" ? "#131b29" : "#ffffff",
      colorBgElevated: mode === "dark" ? "#1a2434" : "#ffffff",
      // Match --input and --border in index.css for AntD and native controls.
      colorBorder: mode === "dark" ? "hsl(217, 22%, 30%)" : "hsl(216, 20%, 76%)",
      colorBorderSecondary: mode === "dark" ? "hsl(217, 24%, 21%)" : "hsl(218, 24%, 88%)",
      colorSplit: mode === "dark" ? "hsl(217, 24%, 21%)" : "hsl(218, 24%, 88%)",
      colorText: mode === "dark" ? "#e6edf7" : "#0f172a",
      colorTextSecondary: mode === "dark" ? "#8fa1ba" : "#475569",
      fontFamily: '"Inter", "HarmonyOS Sans SC", "PingFang SC", "Microsoft YaHei UI", "Microsoft YaHei", "Noto Sans CJK SC", "Noto Sans SC", system-ui, sans-serif',
      fontSize: 14,
      fontSizeSM: 13,
      borderRadius: dimensions.borderRadius,
      motionDurationFast: "0.12s",
      motionDurationMid: "0.18s",
      motionDurationSlow: "0.24s",
      controlHeight: dimensions.controlHeight,
      controlHeightSM: dimensions.controlHeightSM,
      controlHeightLG: dimensions.controlHeightLG,
      boxShadow: mode === "dark"
        ? "0 18px 48px rgb(0 0 0 / 50%)"
        : "0 10px 32px rgb(15 23 42 / 12%)",
    },
    components: {
      Button: {
        primaryShadow: "none",
        defaultShadow: "none",
        // 主色兼作幽灵按钮文字，暗色主题仅给实心主按钮使用深色文字。
        primaryColor: mode === "dark" ? "#090d14" : "#ffffff",
        colorPrimary: mode === "dark" ? "#5592ff" : "#2452d6",
        colorPrimaryHover: mode === "dark" ? "#78a9ff" : "#1d44b8",
        colorPrimaryActive: mode === "dark" ? "#4f8bff" : "#173899",
        ...(mode === "dark" ? {
          defaultHoverColor: "#78a9ff",
          defaultHoverBorderColor: "#4f8bff",
          defaultActiveColor: "#93c5fd",
          defaultActiveBorderColor: "#60a5fa",
        } : {}),
        paddingInline: 16,
        paddingInlineSM: 12,
      },
      Tabs: { horizontalItemGutter: 24, titleFontSize: 14 },
      Table: {
        cellPaddingBlock: dimensions.cellBlock,
        cellPaddingInline: dimensions.cellInline,
        cellPaddingBlockMD: dimensions.cellCompact,
        cellPaddingInlineMD: dimensions.cellInline,
        cellPaddingBlockSM: dimensions.cellCompact,
        cellPaddingInlineSM: dimensions.cellInline,
        headerBorderRadius: 0,
        headerBg: mode === "dark" ? "#0e1522" : "#f6f8fb",
        headerColor: mode === "dark" ? "#8fa1ba" : "#475569",
        // 主色按暗色 8%、浅色 4% 与容器底色预混，避免横向滚动时固定列透字。
        rowHoverBg: mode === "dark" ? "#18243a" : "#f6f8fd",
      },
      Tag: {
        borderRadiusSM: 6,
      },
      Card: { bodyPadding: dimensions.panelPadding, headerPadding: dimensions.panelPadding, borderRadiusLG: dimensions.panelRadius, headerFontSize: 15 },
      Form: { itemMarginBottom: dimensions.fieldGap },
      Modal: { borderRadiusLG: dimensions.dialogRadius },
      Menu: { itemBorderRadius: dimensions.borderRadius, itemHeight: 38 },
    },
  }), [mode, dimensions])

  function setLocale(value: Locale) { setLocaleState(value); saveLocale(value) }
  return <ConsoleDesignContext.Provider value={{ theme: mode, setTheme: setMode, locale, setLocale }}>
    <ConfigProvider locale={locale === "zh-CN" ? zhCN : enUS} theme={theme} button={{ autoInsertSpace: false }}>
      {children}
    </ConfigProvider>
  </ConsoleDesignContext.Provider>
}

export function useOptionalConsoleDesign() {
  return useContext(ConsoleDesignContext)
}

export function useConsoleDesign() {
  const context = useContext(ConsoleDesignContext)
  if (!context) throw new Error("ConsoleDesignProvider is required")
  return context
}
