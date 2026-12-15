import { useEffect, useRef, useState, type DragEvent } from 'react';

/** Spread dropProps on the target. The owner validates the files just as for a picker. */
export function useFileDrop(onFiles: (files: File[]) => void, disabled = false) {
  const [dragging, setDragging] = useState(false);
  const expiry = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(expiry.current), []);

  function reset() {
    window.clearTimeout(expiry.current);
    setDragging(false);
  }

  function onDragOver(event: DragEvent<HTMLElement>) {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = disabled ? 'none' : 'copy';
    if (disabled) return reset();
    setDragging(true);
    // An external drag can be cancelled without a dragleave in the panel iframe.
    // Browsers keep sending dragover while a drag is still in progress.
    window.clearTimeout(expiry.current);
    expiry.current = window.setTimeout(reset, 1500);
  }

  function onDragLeave(event: DragEvent<HTMLElement>) {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
    reset();
  }

  function onDrop(event: DragEvent<HTMLElement>) {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.stopPropagation();
    reset();
    const files = Array.from(event.dataTransfer.files);
    if (!disabled && files.length) onFiles(files);
  }

  return {
    dragging: dragging && !disabled,
    dropProps: { onDragEnter: onDragOver, onDragOver, onDragLeave, onDrop },
  };
}
