import React from 'react';
import type { AppPhase } from '../types';

interface OpeningScreenProps {
  phase: AppPhase;
  cameraError: string | null;
  onEnter: () => void;
  onEnterDemo: () => void;
  onRetryCamera: () => void;
}

export const OpeningScreen: React.FC<OpeningScreenProps> = ({
  phase,
  cameraError,
  onEnter,
  onEnterDemo,
  onRetryCamera,
}) => {
  if (phase === 'active') return null;

  const isDissolving = phase === 'transitioning';
  const isDenied = phase === 'denied';

  return (
    <div className={`opening-overlay${isDissolving ? ' dissolving' : ''}`}>
      <div className="opening-top-spacer" />

      <div className="opening-center">
        <h1 className="opening-wordmark">afterimage.</h1>
        <p className="opening-subtitle">a mirror with a memory.</p>

        {!isDenied ? (
          <>
            <button type="button" className="opening-cta" onClick={onEnter}>
              [ enter the mirror ]
            </button>
            <button type="button" className="opening-secondary-action" onClick={onEnterDemo}>
              no camera? try synthetic demo
            </button>
          </>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12, marginTop: 18 }}>
            <p className="opening-privacy" style={{ color: 'rgba(241, 239, 231, 0.72)' }}>
              {cameraError ?? 'camera access unavailable.'}
            </p>
            <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', justifyContent: 'center' }}>
              <button type="button" className="opening-cta" style={{ marginTop: 0 }} onClick={onRetryCamera}>
                [ retry camera ]
              </button>
              <button type="button" className="opening-cta" style={{ marginTop: 0 }} onClick={onEnterDemo}>
                [ open demo feed ]
              </button>
            </div>
          </div>
        )}
      </div>

      <footer className="opening-footer">
        <div className="opening-credit">
          <span>an experiment by parmeshar</span>
          <a href="https://zyreon.co" target="_blank" rel="noreferrer">
            zyreon.co
          </a>
        </div>
        <p className="opening-privacy">your camera stays on your device.</p>
      </footer>
    </div>
  );
};
