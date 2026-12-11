import testDesktop from '@/mocks/test-desktop.svg';

// Mocked mode only (vite --mode mocked): a colourful host picture on the stage, where the KVM video
// would be, so the glass over it can be seen and checked. Never rendered in a real build.
export const MockDesktop = () => (
  <img className="mios-mock-desktop" src={testDesktop} alt="" aria-hidden="true" draggable={false} />
);
