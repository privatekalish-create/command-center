import type { AgentRecord, BrowserProfileRecord } from '@command-center/shared';
import { LiveBrowserPanel } from '../env/LiveBrowserPanel.js';

interface BrowserPanelProps {
  agent?: AgentRecord | null;
  profile: BrowserProfileRecord | null;
  allProfiles?: BrowserProfileRecord[];
  onProfileUpdated: (profile: BrowserProfileRecord) => void;
  onBrowserProfilesChanged?: () => Promise<void>;
  onExpandToggle?: () => void;
  expanded?: boolean;
}

export function BrowserPanel(props: BrowserPanelProps) {
  return <LiveBrowserPanel {...props} />;
}
