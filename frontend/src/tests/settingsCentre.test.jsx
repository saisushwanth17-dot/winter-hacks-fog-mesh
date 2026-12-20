import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import SettingsView from "../components/SettingsView";
import { useDriverGps } from "../hooks/useDriverGps";
import {
  DEFAULT_SETTINGS,
  SETTINGS_STORAGE_KEY,
  isInQuietHours,
  loadSettings,
  saveSettings,
  shouldDeliverNotification,
  validatePhoneNumber,
} from "../services/settingsStore";

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

function makeMockNotifService(permission = "default") {
  return {
    reconcileNotificationState: vi.fn(async () => ({
      local: { supported: true, permission, secureContext: true },
      capabilities: { supported: true, localSupported: true, permission },
    })),
    enableLocalNotifications: vi.fn(async () => ({ permission: "granted" })),
    sendLocalTestNotification: vi.fn(async () => ({
      deliveryMode: "service-worker",
      history: [],
    })),
  };
}

function cloneDefaults() {
  return JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
}

describe("Settings & Safety Centre", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("validates phone numbers and persists settings locally", () => {
    expect(validatePhoneNumber("+91 98765 43210").valid).toBe(true);
    expect(validatePhoneNumber("12345").valid).toBe(false);
    expect(validatePhoneNumber("abc-123").valid).toBe(false);
    expect(validatePhoneNumber("").valid).toBe(false);

    const storage = makeMemoryStorage();
    const custom = cloneDefaults();
    custom.app.theme = "light";
    custom.assistance.language = "HI";
    saveSettings(custom, storage);

    const loaded = loadSettings(storage);
    expect(loaded.app.theme).toBe("light");
    expect(loaded.assistance.language).toBe("HI");
    expect(storage.getItem(SETTINGS_STORAGE_KEY)).toBeTruthy();
  });

  it("renders all six categories and toggles notification preferences cleanly", async () => {
    let state = cloneDefaults();
    const onUpdateSettings = vi.fn((updater) => {
      state = updater(state);
    });
    const notifSvc = makeMockNotifService("granted");

    const { rerender } = render(
      <SettingsView
        settings={state}
        onUpdateSettings={onUpdateSettings}
        onResetSettings={vi.fn()}
        onClearTripData={vi.fn()}
        gpsState={{ gpsStatus: "STANDBY" }}
        notificationService={notifSvc}
      />
    );

    const nav = screen.getByRole("navigation", { name: "Settings categories" });
    for (const label of [
      "Notifications & Alerts",
      "Emergency Contacts",
      "Driver & Vehicle",
      "Driver Assistance",
      "Location & Privacy",
      "App Preferences",
    ]) {
      expect(within(nav).getByRole("button", { name: label })).toBeInTheDocument();
    }

    await waitFor(() => {
      expect(screen.getByText("Browser notifications: ON")).toBeInTheDocument();
    });

    const masterSwitch = screen.getByRole("switch", { name: /Enable Notifications/i });
    expect(masterSwitch).toHaveAttribute("aria-checked", "true");

    // Disable one category, then turn master OFF and back ON to confirm preservation
    const stoppedToggle = screen.getByRole("switch", { name: /Stopped vehicle warnings/i });
    fireEvent.click(stoppedToggle);
    expect(state.notifications.stoppedVehicleAlerts).toBe(false);

    fireEvent.click(masterSwitch);
    expect(state.notifications.masterEnabled).toBe(false);
    expect(state.notifications.stoppedVehicleAlerts).toBe(false);
    expect(state.notifications.fogAlerts).toBe(true);

    rerender(
      <SettingsView
        settings={state}
        onUpdateSettings={onUpdateSettings}
        onResetSettings={vi.fn()}
        onClearTripData={vi.fn()}
        gpsState={{ gpsStatus: "STANDBY" }}
        notificationService={notifSvc}
      />
    );
    expect(
      screen.getByRole("switch", { name: /Fog & low-visibility alerts/i })
    ).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Test Local Notification" })
    ).toBeDisabled();

    // Turn master back ON -> previous selections remain intact
    fireEvent.click(screen.getByRole("switch", { name: /Enable Notifications/i }));
    expect(state.notifications.masterEnabled).toBe(true);
    expect(state.notifications.stoppedVehicleAlerts).toBe(false);
    expect(state.notifications.fogAlerts).toBe(true);

    // Ensure zero technical jargon leaks into normal user UI
    expect(screen.queryByText(/localhost/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/\/notifications\/config/)).not.toBeInTheDocument();
    expect(screen.queryByText(/404/)).not.toBeInTheDocument();
  });

  it("enforces master switch, category toggles, severity threshold, and quiet mode in shouldDeliverNotification", () => {
    const base = cloneDefaults().notifications;
    const midDay = new Date(2026, 11, 20, 14, 0, 0);
    const lateNight = new Date(2026, 11, 20, 23, 30, 0);

    expect(
      shouldDeliverNotification({ notifications: base, category: "fog", severity: "PATCHY_FOG", nowDate: midDay })
    ).toEqual({ allowed: true, reason: null });

    expect(
      shouldDeliverNotification({
        notifications: { ...base, masterEnabled: false },
        category: "pileup",
        severity: "PILEUP_RISK",
        nowDate: midDay,
      })
    ).toEqual({ allowed: false, reason: "MASTER_DISABLED" });

    expect(
      shouldDeliverNotification({
        notifications: { ...base, stoppedVehicleAlerts: false },
        category: "stoppedVehicle",
        severity: "HIGH",
        nowDate: midDay,
      })
    ).toEqual({ allowed: false, reason: "CATEGORY_DISABLED" });

    expect(
      shouldDeliverNotification({
        notifications: { ...base, severityThreshold: "CRITICAL" },
        category: "fog",
        severity: "PATCHY_FOG",
        nowDate: midDay,
      })
    ).toEqual({ allowed: false, reason: "BELOW_THRESHOLD" });

    expect(
      shouldDeliverNotification({
        notifications: { ...base, severityThreshold: "HIGH_AND_CRITICAL" },
        category: "roadBlockage",
        severity: "HIGH",
        nowDate: midDay,
      })
    ).toEqual({ allowed: true, reason: null });

    expect(isInQuietHours(lateNight, "22:00", "06:00")).toBe(true);
    expect(isInQuietHours(midDay, "22:00", "06:00")).toBe(false);

    // Non-critical blocked during quiet mode, critical breaks through
    expect(
      shouldDeliverNotification({
        notifications: { ...base, quietModeEnabled: true, quietStart: "22:00", quietEnd: "06:00" },
        category: "fog",
        severity: "PATCHY_FOG",
        nowDate: lateNight,
      })
    ).toEqual({ allowed: false, reason: "QUIET_MODE" });
    expect(
      shouldDeliverNotification({
        notifications: { ...base, quietModeEnabled: true, quietStart: "22:00", quietEnd: "06:00" },
        category: "pileup",
        severity: "PILEUP_RISK",
        nowDate: lateNight,
      })
    ).toEqual({ allowed: true, reason: null });
  });

  it("renders all 6 notification subsections, quiet mode schedule, alert history source pills, clear confirmation, and reset defaults", async () => {
    let state = cloneDefaults();
    const onUpdateSettings = vi.fn((updater) => {
      state = updater(state);
    });
    const onClearHistory = vi.fn(async () => {});
    const notifSvc = makeMockNotifService("granted");

    const history = [
      {
        eventId: "local-1",
        title: "ZeroVis Local Test Alert",
        body: "Local alert working.",
        severity: "PATCHY_FOG",
        category: "fog",
        source: "local",
        receivedAtMs: 1_766_025_600_000,
      },
      {
        eventId: "remote-1",
        title: "Remote Corridor Warning",
        body: "Delivered remotely.",
        severity: "PILEUP_RISK",
        category: "pileup",
        source: "remote",
        receivedAtMs: 1_766_025_660_000,
      },
    ];

    const { rerender } = render(
      <SettingsView
        settings={state}
        onUpdateSettings={onUpdateSettings}
        onResetSettings={vi.fn()}
        onClearTripData={vi.fn()}
        gpsState={{ gpsStatus: "STANDBY" }}
        notificationHistory={history}
        onClearHistory={onClearHistory}
        notificationService={notifSvc}
      />
    );

    expect(screen.getByText("1. General Notifications")).toBeInTheDocument();
    expect(screen.getByText("2. Alert Categories")).toBeInTheDocument();
    expect(screen.getByText("3. Alert Severity")).toBeInTheDocument();
    expect(screen.getByText("4. Sound & Voice")).toBeInTheDocument();
    expect(screen.getByText("5. Quiet Mode")).toBeInTheDocument();
    expect(screen.getByText("6. Notification History")).toBeInTheDocument();

    // All 6 categories exist independently
    expect(screen.getByRole("switch", { name: /Highway hazard alerts/i })).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: /Route-related safety alerts/i })).toBeInTheDocument();

    // Severity selection updates preference
    fireEvent.click(screen.getByLabelText(/Critical only/i));
    expect(state.notifications.severityThreshold).toBe("CRITICAL");

    // Quiet mode enables schedule pickers
    fireEvent.click(screen.getByRole("switch", { name: /Quiet mode/i }));
    rerender(
      <SettingsView
        settings={state}
        onUpdateSettings={onUpdateSettings}
        onResetSettings={vi.fn()}
        onClearTripData={vi.fn()}
        gpsState={{ gpsStatus: "STANDBY" }}
        notificationHistory={history}
        onClearHistory={onClearHistory}
        notificationService={notifSvc}
      />
    );
    expect(screen.getByLabelText("Quiet hours start")).toBeInTheDocument();
    expect(screen.getByLabelText("Quiet hours end")).toBeInTheDocument();

    // Alert History distinguishes Local Alert vs Remote Push + confirms clear
    expect(screen.getByText("Local Alert")).toBeInTheDocument();
    expect(screen.getByText("Remote Push")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear History" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm Clear" }));
    await waitFor(() => {
      expect(onClearHistory).toHaveBeenCalledTimes(1);
    });

    // Reset notification preferences with confirmation
    fireEvent.click(screen.getByRole("button", { name: "Reset to Defaults" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm Reset" }));
    expect(state.notifications.severityThreshold).toBe("ALL");
    expect(state.notifications.quietModeEnabled).toBe(false);
  });

  it("validates, saves, tests locally, and confirms deletion of emergency contacts", async () => {
    let state = cloneDefaults();
    const onUpdateSettings = vi.fn((updater) => {
      state = updater(state);
    });
    const notifSvc = makeMockNotifService("default");

    const { rerender } = render(
      <SettingsView
        settings={state}
        onUpdateSettings={onUpdateSettings}
        onResetSettings={vi.fn()}
        onClearTripData={vi.fn()}
        gpsState={{ gpsStatus: "STANDBY" }}
        notificationService={notifSvc}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Emergency Contacts" }));
    fireEvent.click(screen.getAllByRole("button", { name: "Add Contact" })[0]);

    fireEvent.change(screen.getByLabelText("Contact name"), {
      target: { value: "Asha Singh" },
    });
    fireEvent.change(screen.getByLabelText("Phone number"), {
      target: { value: "1234" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save Contact" }));
    expect(screen.getByText(/10 to 15 digit/)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Phone number"), {
      target: { value: "+91 98765 43210" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save Contact" }));
    expect(state.emergencyContacts.primary.name).toBe("Asha Singh");

    rerender(
      <SettingsView
        settings={state}
        onUpdateSettings={onUpdateSettings}
        onResetSettings={vi.fn()}
        onClearTripData={vi.fn()}
        gpsState={{ gpsStatus: "STANDBY" }}
        notificationService={notifSvc}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Test Contact Details" }));
    expect(
      screen.getByText(/no message was sent/i)
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Confirm Remove" }));
    expect(state.emergencyContacts.primary).toBeNull();
  });

  it("supports driver profile, assistance volume, privacy clear trip data, and app reset confirmation", async () => {
    let state = cloneDefaults();
    const onUpdateSettings = vi.fn((updater) => {
      state = updater(state);
    });
    const onClearTripData = vi.fn(async () => {});
    const onResetSettings = vi.fn(() => {
      state = cloneDefaults();
    });
    const notifSvc = makeMockNotifService("default");

    const { rerender } = render(
      <SettingsView
        settings={state}
        onUpdateSettings={onUpdateSettings}
        onResetSettings={onResetSettings}
        onClearTripData={onClearTripData}
        gpsState={{ gpsStatus: "LIVE" }}
        notificationService={notifSvc}
      />
    );

    // Driver & Vehicle Profile (heavy truck shows dimensions)
    fireEvent.click(screen.getByRole("button", { name: "Driver & Vehicle" }));
    expect(screen.getByText("Vehicle Dimensions (optional)")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Driver name (optional)"), {
      target: { value: "Rajesh" },
    });
    expect(state.profile.driverName).toBe("Rajesh");

    // Driver Assistance volume
    fireEvent.click(screen.getByRole("button", { name: "Driver Assistance" }));
    fireEvent.change(screen.getByLabelText(/Alert volume/), {
      target: { value: "60" },
    });
    expect(state.assistance.volume).toBeCloseTo(0.6);

    // Privacy & Location clear trip data confirmation
    fireEvent.click(screen.getByRole("button", { name: "Location & Privacy" }));
    fireEvent.click(screen.getByRole("button", { name: "Clear Trip Data" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm Clear" }));
    await waitFor(() => {
      expect(onClearTripData).toHaveBeenCalledTimes(1);
    });

    // App Preferences theme + reset confirmation
    fireEvent.click(screen.getByRole("button", { name: "App Preferences" }));
    fireEvent.click(screen.getByRole("button", { name: "Light" }));
    expect(state.app.theme).toBe("light");

    fireEvent.click(screen.getByRole("button", { name: "Reset Settings" }));
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Confirm Reset" }));
    expect(onResetSettings).toHaveBeenCalledTimes(1);

    rerender(
      <SettingsView
        settings={state}
        onUpdateSettings={onUpdateSettings}
        onResetSettings={onResetSettings}
        onClearTripData={onClearTripData}
        gpsState={{ gpsStatus: "LIVE" }}
        notificationService={notifSvc}
      />
    );
    expect(screen.getByText("About ZeroVis")).toBeInTheDocument();
  });

  it("displays real location permission states, instructions, and Check Again behavior", async () => {
    let state = cloneDefaults();
    const onUpdateSettings = vi.fn((updater) => {
      state = updater(state);
    });
    const notifSvc = makeMockNotifService("default");
    const requestLocationAccess = vi.fn(async () => ({
      status: "granted",
      position: { lat: 28.59, lon: 77.03, accuracy: 18 },
    }));
    const recheckPermission = vi.fn(async () => ({ status: "granted" }));

    const { rerender } = render(
      <SettingsView
        settings={state}
        onUpdateSettings={onUpdateSettings}
        onResetSettings={vi.fn()}
        onClearTripData={vi.fn()}
        gpsState={{
          gpsStatus: "STANDBY",
          permissionState: "prompt",
          position: null,
          requestLocationAccess,
          recheckPermission,
        }}
        notificationService={notifSvc}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Location & Privacy" }));
    expect(screen.getByText("NOT REQUESTED")).toBeInTheDocument();
    expect(
      screen.getByText("Location access has not been enabled yet.")
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Your location is used to support live route guidance and location-aware safety features."
      )
    ).toBeInTheDocument();
    expect(requestLocationAccess).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Enable Location Access" }));
    await waitFor(() => {
      expect(requestLocationAccess).toHaveBeenCalledTimes(1);
    });

    // Granted state shows ACTIVE + Check Permission
    rerender(
      <SettingsView
        settings={state}
        onUpdateSettings={onUpdateSettings}
        onResetSettings={vi.fn()}
        onClearTripData={vi.fn()}
        gpsState={{
          gpsStatus: "LIVE",
          permissionState: "granted",
          position: { lat: 28.59, lon: 77.03, accuracy: 18 },
          requestLocationAccess,
          recheckPermission,
        }}
        notificationService={notifSvc}
      />
    );
    expect(screen.getByText("ACTIVE")).toBeInTheDocument();
    expect(
      screen.getByText("Location access is enabled.", {
        selector: ".settings-row-desc",
      })
    ).toBeInTheDocument();
    expect(screen.getByText(/±18 m/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Check Permission" }));
    await waitFor(() => {
      expect(recheckPermission).toHaveBeenCalledTimes(1);
    });

    // Blocked state replaces Enable Location Access with How to Enable Location + Check Again
    requestLocationAccess.mockClear();
    recheckPermission.mockClear();
    recheckPermission.mockResolvedValueOnce({ status: "denied" });
    rerender(
      <SettingsView
        settings={state}
        onUpdateSettings={onUpdateSettings}
        onResetSettings={vi.fn()}
        onClearTripData={vi.fn()}
        gpsState={{
          gpsStatus: "DENIED",
          permissionState: "denied",
          position: null,
          requestLocationAccess,
          recheckPermission,
        }}
        notificationService={notifSvc}
      />
    );
    expect(screen.getByText("BLOCKED")).toBeInTheDocument();
    expect(
      screen.getByText("Location access is currently blocked for ZeroVis.")
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Enable Location Access" })
    ).not.toBeInTheDocument();

    const helpBtn = screen.getByRole("button", { name: "How to Enable Location" });
    expect(helpBtn).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(helpBtn);
    expect(helpBtn).toHaveAttribute("aria-expanded", "true");
    expect(
      screen.getByText("Open the browser's site settings for ZeroVis.")
    ).toBeInTheDocument();
    expect(
      screen.getByText("Change Location permission to Allow.")
    ).toBeInTheDocument();
    expect(
      screen.getByText("Return to ZeroVis and select Check Again.")
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Check Again" }));
    await waitFor(() => {
      expect(recheckPermission).toHaveBeenCalledTimes(1);
    });
    // Must never re-prompt geolocation when blocked
    expect(requestLocationAccess).not.toHaveBeenCalled();

    // Unsupported Permissions API handled gracefully without throwing
    recheckPermission.mockResolvedValueOnce({
      status: "denied",
      unsupportedPermissionsApi: true,
    });
    fireEvent.click(screen.getByRole("button", { name: "Check Again" }));
    await waitFor(() => {
      expect(
        screen.getByText(/Unable to check permission automatically/i)
      ).toBeInTheDocument();
    });

    // Unavailable state hides raw technical error strings
    rerender(
      <SettingsView
        settings={state}
        onUpdateSettings={onUpdateSettings}
        onResetSettings={vi.fn()}
        onClearTripData={vi.fn()}
        gpsState={{
          gpsStatus: "UNSUPPORTED",
          permissionState: "unavailable",
          position: null,
          locationError: "RAW_BROWSER_ERROR_CODE_99",
          requestLocationAccess,
          recheckPermission,
        }}
        notificationService={notifSvc}
      />
    );
    expect(screen.getByText("UNAVAILABLE")).toBeInTheDocument();
    expect(
      screen.queryByText(/RAW_BROWSER_ERROR_CODE_99/)
    ).not.toBeInTheDocument();
  });

  it("recheckPermission queries Permissions API without re-prompting and handles missing API gracefully", async () => {
    const origGeo = navigator.geolocation;
    const origPerms = navigator.permissions;
    const origSecure = window.isSecureContext;

    const getCurrentPosition = vi.fn((success) => {
      success({ coords: { latitude: 28.61, longitude: 77.2, accuracy: 12 } });
    });
    const watchPosition = vi.fn(() => 1);
    const clearWatch = vi.fn();
    let mockPermState = "denied";
    const statusObj = {
      get state() {
        return mockPermState;
      },
      onchange: null,
    };
    const query = vi.fn(async () => statusObj);

    Object.defineProperty(window, "isSecureContext", {
      value: true,
      configurable: true,
    });
    Object.defineProperty(navigator, "geolocation", {
      value: { getCurrentPosition, watchPosition, clearWatch },
      configurable: true,
    });
    Object.defineProperty(navigator, "permissions", {
      value: { query },
      configurable: true,
    });

    try {
      const { result, unmount } = renderHook(() =>
        useDriverGps({
          corridorId: "yamuna-expressway",
          locationAccessMode: "while_using",
        })
      );

      await waitFor(() => {
        expect(result.current.permissionState).toBe("denied");
      });

      // Blocked recheck stays denied and never calls getCurrentPosition
      let res;
      await act(async () => {
        res = await result.current.recheckPermission();
      });
      expect(res.status).toBe("denied");
      expect(getCurrentPosition).not.toHaveBeenCalled();

      // User changes permission to Allow in browser site settings, then clicks Check Again
      mockPermState = "granted";
      await act(async () => {
        res = await result.current.recheckPermission();
      });
      expect(res.status).toBe("granted");
      expect(result.current.permissionState).toBe("granted");
      expect(getCurrentPosition).toHaveBeenCalledTimes(1);
      expect(result.current.position).toEqual({
        lat: 28.61,
        lon: 77.2,
        accuracy: 12,
      });

      // Missing Permissions API handled gracefully without throwing
      Object.defineProperty(navigator, "permissions", {
        value: undefined,
        configurable: true,
      });
      await act(async () => {
        res = await result.current.recheckPermission();
      });
      expect(res.unsupportedPermissionsApi).toBe(true);
      expect(getCurrentPosition).toHaveBeenCalledTimes(1);

      unmount();
    } finally {
      Object.defineProperty(window, "isSecureContext", {
        value: origSecure,
        configurable: true,
      });
      Object.defineProperty(navigator, "geolocation", {
        value: origGeo,
        configurable: true,
      });
      Object.defineProperty(navigator, "permissions", {
        value: origPerms,
        configurable: true,
      });
    }
  });
});
