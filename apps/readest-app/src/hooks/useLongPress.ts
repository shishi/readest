import { useCallback, useEffect, useRef, useState } from 'react';

interface UseLongPressOptions {
  onTap?: () => void;
  onLongPress?: () => void;
  onContextMenu?: (e: React.MouseEvent) => void;
  onCancel?: () => void;
  threshold?: number;
  moveThreshold?: number;
  touch?: {
    threshold: number;
    moveThreshold: number;
    contextMenuTriggersLongPress?: boolean;
  };
}

interface Press {
  pointerId: number;
  x: number;
  y: number;
  moveThreshold: number;
  triggered: boolean;
}

const movedTooFar = (press: Press, e: React.PointerEvent) =>
  Math.abs(e.clientX - press.x) > press.moveThreshold ||
  Math.abs(e.clientY - press.y) > press.moveThreshold;

interface UseLongPressResult {
  pressing: boolean;
  handlers: {
    onPointerDown: (e: React.PointerEvent) => void;
    onPointerUp: (e: React.PointerEvent) => void;
    onPointerMove: (e: React.PointerEvent) => void;
    onPointerCancel: (e: React.PointerEvent) => void;
    onPointerLeave: (e: React.PointerEvent) => void;
    onClick: (e: React.MouseEvent) => void;
    onContextMenu: (e: React.MouseEvent) => void;
  };
}

export const useLongPress = (
  {
    onTap,
    onLongPress,
    onContextMenu,
    onCancel,
    threshold = 500,
    moveThreshold = 10,
    touch,
  }: UseLongPressOptions,
  deps: React.DependencyList,
): UseLongPressResult => {
  const [pressing, setPressing] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout>>(null);
  const pressDelayRef = useRef<ReturnType<typeof setTimeout>>(null);
  const pressRef = useRef<Press | null>(null);
  const lastPressWasTouch = useRef(false);
  const touchLongPressHandled = useRef(false);
  const onLongPressRef = useRef(onLongPress);

  useEffect(() => {
    onLongPressRef.current = onLongPress;
  }, [onLongPress]);

  const stopTimers = useCallback(() => {
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    if (pressDelayRef.current !== null) clearTimeout(pressDelayRef.current);
    timerRef.current = null;
    pressDelayRef.current = null;
  }, []);

  const reset = useCallback(() => {
    pressRef.current = null;
    stopTimers();
    setPressing(false);
  }, [stopTimers]);

  const triggerLongPress = useCallback(() => {
    const press = pressRef.current;
    if (!press || press.triggered) return;
    press.triggered = true;
    touchLongPressHandled.current = lastPressWasTouch.current;
    stopTimers();
    setPressing(false);
    onLongPressRef.current?.();
  }, [stopTimers]);

  const handlePointerDown = useCallback(
    (e: React.PointerEvent) => {
      if (pressRef.current || (e.pointerType === 'mouse' && e.button !== 0)) return;
      const isTouch = e.pointerType === 'touch';
      const touchOptions = isTouch ? touch : undefined;
      lastPressWasTouch.current = isTouch;
      touchLongPressHandled.current = false;
      pressRef.current = {
        pointerId: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        moveThreshold: touchOptions?.moveThreshold ?? moveThreshold,
        triggered: false,
      };

      pressDelayRef.current = setTimeout(() => {
        setPressing(true);
      }, 100);

      timerRef.current = setTimeout(triggerLongPress, touchOptions?.threshold ?? threshold);
    },
    [moveThreshold, threshold, touch, triggerLongPress],
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent) => {
      const press = pressRef.current;
      if (press?.pointerId === e.pointerId && movedTooFar(press, e)) {
        onCancel?.();
        reset();
      }
    },
    [onCancel, reset],
  );

  const handlePointerUp = useCallback(
    (e: React.PointerEvent) => {
      const press = pressRef.current;
      if (!press || e.pointerId !== press.pointerId) return;

      const shouldTap = !press.triggered && !movedTooFar(press, e);
      reset();
      if (shouldTap) onTap?.();
    },
    [onTap, reset],
  );

  const handleCancel = useCallback(
    (e: React.PointerEvent) => {
      if (e.pointerId !== pressRef.current?.pointerId) return;
      onCancel?.();
      reset();
    },
    [onCancel, reset],
  );

  const handleClick = useCallback(
    (e: React.MouseEvent) => {
      // Keyboard and assistive activation can dispatch click without a pointerup.
      if (e.detail === 0 && !(e.nativeEvent as PointerEvent).pointerType) onTap?.();
    },
    [onTap],
  );

  const handleContextMenu = useCallback(
    (e: React.MouseEvent) => {
      const native = e.nativeEvent as MouseEvent & {
        pointerType?: string;
        sourceCapabilities?: { firesTouchEvents: boolean };
      };
      const isTouchMenu =
        native.pointerType === 'touch' ||
        (native.sourceCapabilities?.firesTouchEvents ??
          (native.pointerType === undefined && e.button === 0 && lastPressWasTouch.current));

      // A WebView can send contextmenu before or after pointerup. Use the
      // active press so the native long-press signal cannot select twice.
      if (isTouchMenu && (touch || touchLongPressHandled.current)) {
        e.preventDefault();
        e.stopPropagation();
        if (touch?.contextMenuTriggersLongPress && lastPressWasTouch.current) triggerLongPress();
        return;
      }

      if (onContextMenu) {
        e.preventDefault();
        e.stopPropagation();
        setTimeout(() => {
          onContextMenu(e);
        }, 100);
        reset();
      }
    },
    [onContextMenu, reset, touch, triggerLongPress],
  );

  useEffect(() => {
    return stopTimers;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  return {
    pressing,
    handlers: {
      onPointerDown: handlePointerDown,
      onPointerUp: handlePointerUp,
      onPointerMove: handlePointerMove,
      onPointerCancel: handleCancel,
      onPointerLeave: handleCancel,
      onClick: handleClick,
      onContextMenu: handleContextMenu,
    },
  };
};
