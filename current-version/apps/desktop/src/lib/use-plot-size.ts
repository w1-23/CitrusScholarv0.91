import { useEffect, useRef, useState } from 'react';

export function usePlotSize() {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    function measure() {
      if (!node) return;
      const { clientWidth: width, clientHeight: height } = node;
      setSize(previous => (previous.width === width && previous.height === height ? previous : { width, height }));
    }
    const observer = new ResizeObserver(measure);
    measure(); observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return [ref, size] as const;
}
