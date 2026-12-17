import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Analytics } from '@vercel/analytics/react';
import type { ReactNode } from 'react';
import { ApiError } from '../api/client.ts';
import { CityProvider } from './city.tsx';

const MAX_RETRIES = 2;

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        // A 4xx answer (unknown movie, invalid date) will not change on retry; failures without
        // a response or with a 5xx might.
        retry: (failureCount, error) =>
          !(error instanceof ApiError && error.status !== null && error.status < 500) &&
          failureCount < MAX_RETRIES,
      },
    },
  });
}

export function AppProviders({
  queryClient,
  children,
}: {
  queryClient: QueryClient;
  children: ReactNode;
}) {
  return (
    <QueryClientProvider client={queryClient}>
      <CityProvider>{children}</CityProvider>
      {/* Counts page views, also the ones React Router makes without reloading, and sets no
          cookies. It renders nothing, but it has to sit in the prerendered pages too: React's
          generated ids depend on the tree's shape, and they must match when the browser takes over. */}
      {import.meta.env.VERCEL_ANALYTICS && <Analytics />}
    </QueryClientProvider>
  );
}
