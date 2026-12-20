import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import NotificationHistory from "../components/NotificationHistory";
import NotificationSettings from "../components/NotificationSettings";
import { NOTIFICATION_STATES } from "../services/pushNotificationService";

describe("NotificationSettings & NotificationHistory UI", () => {
  it("renders settings cleanly without auto-prompting permission and shows backend-disabled state", async () => {
    const mockService = {
      reconcileNotificationState: vi.fn(async () => ({
        status: NOTIFICATION_STATES.BACKEND_DISABLED,
        message: "Backend proactive notifications are currently disabled.",
        capabilities: { supported: true, ios: false, standalone: false },
        backendConfig: { enabled: false },
        meta: null,
        swResult: null,
      })),
      enableNotifications: vi.fn(),
      updateNotificationPreferences: vi.fn(),
      disableNotifications: vi.fn(),
      recoverNotificationSubscription: vi.fn(),
      triggerLocalDemoNotification: vi.fn(),
    };

    render(<NotificationSettings service={mockService} />);
    await waitFor(() => {
      expect(screen.getByText("DISABLED ON SERVER")).toBeInTheDocument();
    });
    expect(screen.getByText(/Free · No account required/)).toBeInTheDocument();
    const enableBtn = screen.getByRole("button", { name: "Enable Notifications" });
    expect(enableBtn).toBeDisabled();
    expect(mockService.enableNotifications).not.toHaveBeenCalled();
  });

  it("supports corridor/language selection and explicit Enable -> Active -> Disable flow", async () => {
    let active = false;
    const mockService = {
      reconcileNotificationState: vi.fn(async () =>
        active
          ? {
              status: NOTIFICATION_STATES.SUBSCRIPTION_ACTIVE,
              message: "Proactive notifications active.",
              capabilities: { supported: true, ios: false, standalone: false },
              backendConfig: { enabled: true, vapidPublicKey: "pub" },
              meta: {
                corridorId: "nh-44",
                language: "hi-IN",
                minSeverity: "PATCHY_FOG",
                expiresAtMs: Date.now() + 5 * 24 * 60 * 60 * 1000,
              },
              swResult: null,
            }
          : {
              status: NOTIFICATION_STATES.PERMISSION_NOT_REQUESTED,
              message: "Notifications are not enabled yet.",
              capabilities: { supported: true, ios: false, standalone: false },
              backendConfig: { enabled: true, vapidPublicKey: "pub" },
              meta: null,
              swResult: null,
            }
      ),
      enableNotifications: vi.fn(async (args) => {
        active = true;
        return args;
      }),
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
      expect(screen.getByRole("button", { name: "Enable Notifications" })).toBeEnabled();
    });

    fireEvent.change(screen.getByLabelText("Expressway Corridor"), {
      target: { value: "nh-44" },
    });
    fireEvent.change(screen.getByLabelText("Alert Language"), {
      target: { value: "hi-IN" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Enable Notifications" }));

    await waitFor(() => {
      expect(screen.getByText("ACTIVE")).toBeInTheDocument();
    });
    expect(mockService.enableNotifications).toHaveBeenCalledWith(
      expect.objectContaining({ corridorId: "nh-44", language: "hi-IN" })
    );

    fireEvent.click(screen.getByRole("button", { name: "Disable Notifications" }));
    await waitFor(() => {
      expect(screen.getByText("STANDBY")).toBeInTheDocument();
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
