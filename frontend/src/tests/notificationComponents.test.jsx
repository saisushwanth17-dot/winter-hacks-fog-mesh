import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import NotificationHistory from "../components/NotificationHistory";
import NotificationSettings from "../components/NotificationSettings";
import { NOTIFICATION_STATES } from "../services/pushNotificationService";

describe("NotificationSettings & NotificationHistory UI", () => {
  it("renders clean end-user copy without Remote Web Push / Coming Soon or technical details", async () => {
    const mockService = {
      reconcileNotificationState: vi.fn(async () => ({
        status: NOTIFICATION_STATES.BACKEND_NOT_CONFIGURED,
        capabilities: {
          supported: true,
          localSupported: true,
          permission: "default",
          secureContext: true,
          ios: false,
          standalone: false,
        },
        backendConfig: null,
        local: {
          supported: true,
          permission: "default",
          status: NOTIFICATION_STATES.PERMISSION_NOT_REQUESTED,
          secureContext: true,
          swRegistered: false,
          swReason: "DEV_HMR_PROTECTED",
          swError: null,
        },
        remote: {
          status: NOTIFICATION_STATES.BACKEND_NOT_CONFIGURED,
          configured: false,
          enabled: false,
          apiBaseUrl: "http://localhost:8000",
          message: "Remote push endpoint (/notifications/config) returned HTTP 404.",
        },
        meta: null,
        swResult: null,
      })),
      enableLocalNotifications: vi.fn(),
      sendLocalTestNotification: vi.fn(),
      enableNotifications: vi.fn(),
      updateNotificationPreferences: vi.fn(),
      disableNotifications: vi.fn(),
      recoverNotificationSubscription: vi.fn(),
      triggerLocalDemoNotification: vi.fn(),
    };

    render(<NotificationSettings service={mockService} />);
    await waitFor(() => {
      expect(screen.getByText("Stay informed on the road")).toBeInTheDocument();
    });
    expect(
      screen.getByText(
        "Receive important visibility and expressway safety alerts while using ZeroVis."
      )
    ).toBeInTheDocument();
    expect(screen.getByText("Browser notifications: OFF")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Test Notification" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Install ZeroVis" })).toBeEnabled();

    // No Remote Web Push / Coming Soon / technical details visible
    expect(screen.queryByText(/Remote Web Push/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Coming Soon/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/404/)).not.toBeInTheDocument();
    expect(screen.queryByText(/localhost/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/\/notifications\/config/)).not.toBeInTheDocument();
    expect(screen.queryByText(/service.?worker/i)).not.toBeInTheDocument();
    expect(mockService.enableLocalNotifications).not.toHaveBeenCalled();
  });

  it("enables local notifications and sends a real test alert on Test Notification click", async () => {
    let localPerm = "default";
    const onHistoryUpdated = vi.fn();
    const mockService = {
      reconcileNotificationState: vi.fn(async () => ({
        status: NOTIFICATION_STATES.BACKEND_NOT_CONFIGURED,
        capabilities: {
          supported: true,
          localSupported: true,
          permission: localPerm,
          secureContext: true,
          ios: false,
          standalone: false,
        },
        backendConfig: null,
        local: {
          supported: true,
          permission: localPerm,
          status:
            localPerm === "granted"
              ? NOTIFICATION_STATES.PERMISSION_GRANTED
              : NOTIFICATION_STATES.PERMISSION_NOT_REQUESTED,
          secureContext: true,
          swRegistered: localPerm === "granted",
        },
        remote: null,
        meta: null,
        swResult: null,
      })),
      enableLocalNotifications: vi.fn(async () => {
        localPerm = "granted";
        return { permission: "granted", deliveryMode: "service-worker", swError: null };
      }),
      sendLocalTestNotification: vi.fn(async () => ({
        deliveryMode: "service-worker",
        swWarning: null,
        history: [
          {
            eventId: "local-1",
            title: "ZeroVis Local Test Alert",
            body: "Local safety alerts are working on this device for nh-44.",
            severity: "PATCHY_FOG",
            corridorId: "nh-44",
            language: "hi-IN",
            receivedAtMs: Date.now(),
          },
        ],
      })),
      enableNotifications: vi.fn(),
      updateNotificationPreferences: vi.fn(),
      disableNotifications: vi.fn(),
      recoverNotificationSubscription: vi.fn(),
      triggerLocalDemoNotification: vi.fn(),
    };

    render(
      <NotificationSettings
        service={mockService}
        onHistoryUpdated={onHistoryUpdated}
      />
    );

    fireEvent.change(screen.getByLabelText("Expressway Corridor"), {
      target: { value: "nh-44" },
    });
    fireEvent.change(screen.getByLabelText("Alert Language"), {
      target: { value: "hi-IN" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Test Notification" }));

    await waitFor(() => {
      expect(screen.getByText("Browser notifications: ON")).toBeInTheDocument();
    });
    expect(mockService.enableLocalNotifications).toHaveBeenCalledTimes(1);
    expect(mockService.sendLocalTestNotification).toHaveBeenCalledWith(
      expect.objectContaining({ corridorId: "nh-44", language: "hi-IN" })
    );
    expect(onHistoryUpdated).toHaveBeenCalledTimes(1);
    expect(
      screen.getByText("Test notification sent to this device.")
    ).toBeInTheDocument();
  });

  it("handles Install ZeroVis with native prompt and manual guidance fallback", async () => {
    const promptSpy = vi.fn(async () => {});
    const onClearInstallPrompt = vi.fn();
    const mockService = {
      reconcileNotificationState: vi.fn(async () => ({
        status: NOTIFICATION_STATES.PERMISSION_GRANTED,
        capabilities: {
          supported: true,
          localSupported: true,
          permission: "granted",
          secureContext: true,
          ios: false,
          standalone: false,
        },
        backendConfig: null,
        local: {
          supported: true,
          permission: "granted",
          secureContext: true,
          swRegistered: true,
        },
        remote: null,
        meta: null,
        swResult: null,
      })),
      enableLocalNotifications: vi.fn(),
      sendLocalTestNotification: vi.fn(),
      enableNotifications: vi.fn(),
      updateNotificationPreferences: vi.fn(),
      disableNotifications: vi.fn(),
      recoverNotificationSubscription: vi.fn(),
      triggerLocalDemoNotification: vi.fn(),
    };

    const { rerender } = render(
      <NotificationSettings
        service={mockService}
        installPromptEvent={{ prompt: promptSpy }}
        onClearInstallPrompt={onClearInstallPrompt}
        isStandalone={false}
      />
    );
    await waitFor(() => {
      expect(screen.getByText("Browser notifications: ON")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Install ZeroVis" }));
    await waitFor(() => {
      expect(promptSpy).toHaveBeenCalledTimes(1);
    });
    expect(onClearInstallPrompt).toHaveBeenCalledTimes(1);

    // Without beforeinstallprompt, shows clear manual install guidance
    rerender(
      <NotificationSettings
        service={mockService}
        installPromptEvent={null}
        isStandalone={false}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Install ZeroVis" }));
    expect(
      screen.getByText(/use your browser menu and choose Install app/i)
    ).toBeInTheDocument();
  });

  it("shows friendly instructions and disables Test Notification when denied or unsupported", async () => {
    const deniedService = {
      reconcileNotificationState: vi.fn(async () => ({
        status: NOTIFICATION_STATES.PERMISSION_DENIED,
        capabilities: {
          supported: false,
          localSupported: true,
          permission: "denied",
          secureContext: true,
        },
        backendConfig: null,
        local: {
          supported: true,
          permission: "denied",
          secureContext: true,
        },
        remote: null,
        meta: null,
        swResult: null,
      })),
      enableLocalNotifications: vi.fn(),
      sendLocalTestNotification: vi.fn(),
      enableNotifications: vi.fn(),
      updateNotificationPreferences: vi.fn(),
      disableNotifications: vi.fn(),
      recoverNotificationSubscription: vi.fn(),
      triggerLocalDemoNotification: vi.fn(),
    };

    const { rerender } = render(<NotificationSettings service={deniedService} />);
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Test Notification" })).toBeDisabled();
    });
    expect(screen.getByText("Browser notifications: OFF")).toBeInTheDocument();
    expect(
      screen.getByText(/allow notifications for ZeroVis in your browser settings/i)
    ).toBeInTheDocument();

    const unsupportedService = {
      ...deniedService,
      reconcileNotificationState: vi.fn(async () => ({
        status: NOTIFICATION_STATES.UNSUPPORTED_BROWSER,
        capabilities: {
          supported: false,
          localSupported: false,
          permission: "unsupported",
          secureContext: true,
        },
        backendConfig: null,
        local: {
          supported: false,
          permission: "unsupported",
          secureContext: true,
        },
        remote: null,
        meta: null,
        swResult: null,
      })),
    };

    rerender(<NotificationSettings service={unsupportedService} />);
    await waitFor(() => {
      expect(
        screen.getByText("Your browser doesn't support device notifications.")
      ).toBeInTheDocument();
    });
    expect(screen.getByRole("button", { name: "Test Notification" })).toBeDisabled();
  });

  it("preserves active remote preference update and disable controls", async () => {
    let active = true;
    const mockService = {
      reconcileNotificationState: vi.fn(async () => ({
        status: active
          ? NOTIFICATION_STATES.SUBSCRIPTION_ACTIVE
          : NOTIFICATION_STATES.PERMISSION_NOT_REQUESTED,
        capabilities: {
          supported: true,
          localSupported: true,
          permission: active ? "granted" : "default",
          secureContext: true,
        },
        backendConfig: { enabled: true, vapidPublicKey: "pub" },
        local: {
          supported: true,
          permission: active ? "granted" : "default",
          secureContext: true,
        },
        meta: active
          ? {
              corridorId: "nh-44",
              language: "hi-IN",
              minSeverity: "PATCHY_FOG",
              expiresAtMs: Date.now() + 5 * 24 * 60 * 60 * 1000,
            }
          : null,
        remote: null,
        swResult: null,
      })),
      enableLocalNotifications: vi.fn(),
      sendLocalTestNotification: vi.fn(),
      enableNotifications: vi.fn(),
      updateNotificationPreferences: vi.fn(async () => ({})),
      disableNotifications: vi.fn(async () => {
        active = false;
        return { pendingCleanup: false };
      }),
      recoverNotificationSubscription: vi.fn(),
      triggerLocalDemoNotification: vi.fn(),
    };

    render(<NotificationSettings service={mockService} />);
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Save Preferences" })).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole("button", { name: "Save Preferences" }));
    await waitFor(() => {
      expect(mockService.updateNotificationPreferences).toHaveBeenCalledTimes(1);
    });
    fireEvent.click(screen.getByRole("button", { name: "Disable Alerts" }));
    await waitFor(() => {
      expect(screen.getByText("Browser notifications: OFF")).toBeInTheDocument();
    });
  });

  it("renders English/Hindi notification history cleanly and clears on demand", () => {
    const onClear = vi.fn();
    const records = [
      {
        eventId: "yamuna-expressway#ttp0sb#v4#g0#PILEUP_RISK",
        title: "ZeroVis सिमुलेशन अलर्ट",
        body: "यमुना एक्सप्रेसवे पर सिमुलेटेड गंभीर कोहरे की स्थिति दर्ज की गई है।",
        severity: "PILEUP_RISK",
        corridorId: "yamuna-expressway",
        language: "hi-IN",
        receivedAtMs: 1_766_025_605_000,
      },
      {
        eventId: "yamuna-expressway#ttp0sb#v2#g0#PATCHY_FOG",
        title: "ZeroVis Simulation Advisory",
        body: "Simulated patchy fog has been detected on Yamuna Expressway.",
        severity: "PATCHY_FOG",
        corridorId: "yamuna-expressway",
        language: "en-IN",
        receivedAtMs: 1_766_025_600_000,
      },
    ];

    render(<NotificationHistory records={records} onClearHistory={onClear} />);
    expect(screen.getByText("ZeroVis सिमुलेशन अलर्ट")).toBeInTheDocument();
    expect(screen.getByText("CRITICAL · PILEUP RISK")).toBeInTheDocument();
    expect(screen.getByText("ADVISORY · PATCHY FOG")).toBeInTheDocument();
    expect(screen.getByText(/not live road conditions/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Clear History" }));
    expect(onClear).toHaveBeenCalledTimes(1);
  });
});
