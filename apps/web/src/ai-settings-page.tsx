import { PageHeader } from "@/components/ui/page-header.tsx";
import { AiAccountsCard } from "./ai-accounts-card.tsx";
import { AiProvidersCard } from "./ai-providers-card.tsx";
import { AutoRefreshCard } from "./auto-refresh-card.tsx";
import { CombosCard } from "./combos-card.tsx";
import { DecisionModelCard } from "./decision-model-card.tsx";
import { DictationCard } from "./dictation/dictation-card.tsx";
import { SettingsPlace } from "./found-in-search.tsx";
import { GatewayKeysCard } from "./gateway-keys-card.tsx";
import { HeadroomCheckCard } from "./headroom-check-card.tsx";
import { KeepAliveCard } from "./keep-alive-card.tsx";
import { LoadBalancingCard } from "./load-balancing-card.tsx";
import { ModelMappingsCard } from "./model-mappings-card.tsx";
import { ModelPricesCard } from "./model-prices-card.tsx";
import { OutboundProxyCard } from "./outbound-proxy-card.tsx";
import { RequestBodiesCard } from "./request-bodies-card.tsx";
import { RetriesCard } from "./retries-card.tsx";
import { SpendCapsCard } from "./spend-caps.tsx";
import { TokenCapsCard } from "./token-caps.tsx";
import { ToolSearchCard } from "./tool-search-card.tsx";
import { UsageThrottlingCard } from "./usage-throttling-card.tsx";

// AI Settings (PRD FR-65, §6.8): the AI Accounts the AI Gateway serves from,
// first because they are what the Owner looks at most, then the AI Providers,
// the Decision Model (FR-17) and the rest of the Gateway's configuration,
// apart from the office's own settings in Admin.

export function AiSettingsPage({
  reauthenticate,
  aiProvider,
}: {
  /** An AI Account to sign in again, as a Notice's action asks. */
  reauthenticate?: string | undefined;
  /** An AI Provider with no AI Account left, as a Notice's action asks. */
  aiProvider?: string | undefined;
} = {}) {
  return (
    <section className="space-y-6">
      <PageHeader
        title="AI Settings"
        description={
          <>
            The AI Providers and their accounts, and how the AI Gateway serves
            every Agent&apos;s model calls.
          </>
        }
      />
      <SettingsPlace id="ai-accounts">
        <AiAccountsCard
          reauthenticate={reauthenticate}
          aiProvider={aiProvider}
        />
      </SettingsPlace>
      <SettingsPlace id="ai-providers">
        <AiProvidersCard />
      </SettingsPlace>
      <SettingsPlace id="decision-model">
        <DecisionModelCard />
      </SettingsPlace>
      <SettingsPlace id="dictation">
        <DictationCard />
      </SettingsPlace>
      <SettingsPlace id="load-balancing">
        <LoadBalancingCard />
      </SettingsPlace>
      <SettingsPlace id="usage-throttling">
        <UsageThrottlingCard />
      </SettingsPlace>
      <SettingsPlace id="auto-refresh">
        <AutoRefreshCard />
      </SettingsPlace>
      <SettingsPlace id="keep-alive">
        <KeepAliveCard />
      </SettingsPlace>
      <SettingsPlace id="retries">
        <RetriesCard />
      </SettingsPlace>
      <SettingsPlace id="outbound-proxy">
        <OutboundProxyCard />
      </SettingsPlace>
      <SettingsPlace id="combos">
        <CombosCard />
      </SettingsPlace>
      <SettingsPlace id="model-mappings">
        <ModelMappingsCard />
      </SettingsPlace>
      <SettingsPlace id="gateway-keys">
        <GatewayKeysCard />
      </SettingsPlace>
      <SettingsPlace id="model-prices">
        <ModelPricesCard />
      </SettingsPlace>
      <SettingsPlace id="request-history">
        <RequestBodiesCard />
      </SettingsPlace>
      <SettingsPlace id="token-caps">
        <TokenCapsCard />
      </SettingsPlace>
      <SettingsPlace id="headroom-check">
        <HeadroomCheckCard />
      </SettingsPlace>
      <SettingsPlace id="tool-search">
        <ToolSearchCard />
      </SettingsPlace>
      <SettingsPlace id="spend-caps">
        <SpendCapsCard />
      </SettingsPlace>
    </section>
  );
}
