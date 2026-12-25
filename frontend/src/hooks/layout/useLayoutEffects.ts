import { useEffect } from 'react';

import { useLayoutStore } from '@/stores/layoutStore';

/** Put the density on the document root, where the CSS variables read it. */
function useLayoutEffects(): void {
	const density = useLayoutStore((s) => s.density);

	useEffect(() => {
		document.documentElement.dataset.density = density;
	}, [density]);
}

export { useLayoutEffects };
