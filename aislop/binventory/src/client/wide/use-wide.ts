import { useEffect, useState } from 'preact/hooks';

const WIDE = matchMedia('screen and (min-width: 69rem)');
const PRINT = matchMedia('print');

export function useWide(): boolean {
  const [wide, setWide] = useState(WIDE.matches);
  useEffect(() => {
    const update = () => {
      if (!PRINT.matches) setWide(WIDE.matches);
    };
    update();
    WIDE.addEventListener('change', update);
    PRINT.addEventListener('change', update);
    return () => {
      WIDE.removeEventListener('change', update);
      PRINT.removeEventListener('change', update);
    };
  }, []);
  return wide;
}
