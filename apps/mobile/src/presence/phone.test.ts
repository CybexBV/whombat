import { beforeEach, describe, expect, it, vi } from 'vitest';

const location = vi.hoisted(() => ({
  Accuracy: { Balanced: 3 },
  GeofencingEventType: { Enter: 1, Exit: 2 },
  hasServicesEnabledAsync: vi.fn(),
  getForegroundPermissionsAsync: vi.fn(),
  getBackgroundPermissionsAsync: vi.fn(),
  getLastKnownPositionAsync: vi.fn(),
  getCurrentPositionAsync: vi.fn(),
  hasStartedGeofencingAsync: vi.fn(),
}));
const tasks = vi.hoisted(() => ({ isAvailableAsync: vi.fn(), isTaskRegisteredAsync: vi.fn() }));

vi.mock('expo-location', () => location);
vi.mock('expo-task-manager', () => tasks);
vi.mock('expo-background-task', () => ({ registerTaskAsync: vi.fn(), unregisterTaskAsync: vi.fn() }));
vi.mock('react-native', () => ({ Linking: { openSettings: vi.fn(async () => {}) } }));

const { phonePresenceOs, presenceAccess } = await import('./phone');

const granted = (extra: object = {}) => ({ status: 'granted', canAskAgain: true, ...extra });
const at = (lat: number, accuracy: number) => ({ coords: { latitude: lat, longitude: 5, accuracy } });

beforeEach(() => {
  vi.clearAllMocks();
  tasks.isAvailableAsync.mockResolvedValue(true);
  location.hasServicesEnabledAsync.mockResolvedValue(true);
  location.getBackgroundPermissionsAsync.mockResolvedValue(granted());
});

describe('what the phone allows for Home or Away', () => {
  it('counts iPhone’s Precise Location off and Android’s approximate location as approximate', async () => {
    location.getForegroundPermissionsAsync.mockResolvedValue(granted({ ios: { accuracy: 'reduced' } }));
    expect(await presenceAccess()).toBe('approximate');
    location.getForegroundPermissionsAsync.mockResolvedValue(granted({ android: { accuracy: 'coarse' } }));
    expect(await presenceAccess()).toBe('approximate');
    location.getForegroundPermissionsAsync.mockResolvedValue(granted({ ios: { accuracy: 'full' } }));
    expect(await presenceAccess()).toBe('always');
  });
});

describe('a fix for the engine', () => {
  it('always looks again for a crossing, without asking the person anything', async () => {
    location.getLastKnownPositionAsync.mockResolvedValue(at(51, 10));
    location.getCurrentPositionAsync.mockResolvedValue(at(52, 20));
    expect(await phonePresenceOs.fix('fresh')).toEqual({ lat: 52, lon: 5, accuracyM: 20 });
    expect(location.getLastKnownPositionAsync).not.toHaveBeenCalled();
    expect(location.getCurrentPositionAsync).toHaveBeenCalledWith(
      expect.objectContaining({ mayShowUserSettingsDialog: false }),
    );
  });

  it('takes the last known fix for a renewal when there is one, and looks again when there isn’t', async () => {
    location.getLastKnownPositionAsync.mockResolvedValue(at(51, 10));
    expect(await phonePresenceOs.fix('recent')).toEqual({ lat: 51, lon: 5, accuracyM: 10 });
    expect(location.getCurrentPositionAsync).not.toHaveBeenCalled();

    location.getLastKnownPositionAsync.mockResolvedValue(null);
    location.getCurrentPositionAsync.mockResolvedValue(at(52, 20));
    expect(await phonePresenceOs.fix('recent')).toEqual({ lat: 52, lon: 5, accuracyM: 20 });
    expect(location.getCurrentPositionAsync).toHaveBeenCalledWith(
      expect.objectContaining({ mayShowUserSettingsDialog: false }),
    );
  });
});
