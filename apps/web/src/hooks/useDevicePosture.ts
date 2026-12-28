import { useEffect, useState } from 'react';
import {
  FoldableBridge,
  isNativeAndroid,
  type DevicePostureSnapshot,
  type DeviceSizeClass,
  type FoldPosture,
  type HingeRect,
} from '../lib/mobileBridge.js';

export type { DevicePostureSnapshot, DeviceSizeClass, FoldPosture, HingeRect };

function readInitialPosture(): DevicePostureSnapshot {
  const width = typeof window !== 'undefined' ? window.innerWidth : 1280;
  let sizeClass: DeviceSizeClass = 'expanded';
  if (width < 600) sizeClass = 'compact';
  else if (width < 840) sizeClass = 'medium';
  return {
    sizeClass,
    posture: 'flat',
    hingeRect: { x: 0, y: 0, width: 0, height: 0 },
  };
}

function applyPostureToDocument(snapshot: DevicePostureSnapshot, mobileApp: boolean): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.dataset.sizeClass = snapshot.sizeClass;
  root.dataset.foldPosture = snapshot.posture;
  root.dataset.mobileApp = mobileApp ? 'true' : 'false';
  root.style.setProperty('--fold-hinge-x', `${Math.max(0, Math.round(snapshot.hingeRect.x))}px`);
  root.style.setProperty('--fold-hinge-y', `${Math.max(0, Math.round(snapshot.hingeRect.y))}px`);
  root.style.setProperty('--fold-hinge-width', `${Math.max(0, Math.round(snapshot.hingeRect.width))}px`);
  root.style.setProperty('--fold-hinge-height', `${Math.max(0, Math.round(snapshot.hingeRect.height))}px`);
}

export function useDevicePosture(): DevicePostureSnapshot & { isMobileApp: boolean; isDesktopLayout: boolean } {
  const isMobileApp = isNativeAndroid();
  const [postureState, setPostureState] = useState<DevicePostureSnapshot>(() => readInitialPosture());

  useEffect(() => {
    applyPostureToDocument(postureState, isMobileApp);
  }, [postureState, isMobileApp]);

  useEffect(() => {
    let disposed = false;
    let removeListener: (() => Promise<void>) | null = null;

    void FoldableBridge.getPosture().then((snap) => {
      if (!disposed && snap) {
        setPostureState(snap);
      }
    });

    void FoldableBridge.addListener('postureChanged', (snap) => {
      if (!disposed && snap) {
        setPostureState(snap);
      }
    }).then((handle) => {
      if (disposed) {
        void handle.remove();
      } else {
        removeListener = handle.remove;
      }
    });

    return () => {
      disposed = true;
      if (removeListener) void removeListener();
    };
  }, []);

  const isDesktopLayout =
    !isMobileApp && postureState.sizeClass === 'expanded' && postureState.posture === 'flat';

  return {
    ...postureState,
    isMobileApp,
    isDesktopLayout,
  };
}
