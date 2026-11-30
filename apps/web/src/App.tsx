import { createBrowserRouter, Navigate, RouterProvider } from 'react-router';
import { Toaster } from 'sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { AppShell } from '@/components/AppShell';
import { NetworkErrorProvider } from '@/components/NetworkErrorBanner';
import { AuthProvider } from '@/hooks/useAuth';
import { ApiQueryClientProvider } from '@/lib/queryClient';
import { Home } from '@/screens/Home';
import { ProjectsIndex } from '@/screens/ProjectsIndex';
import { ProjectDetail } from '@/screens/ProjectDetail';
import { ProjectEdit } from '@/screens/ProjectEdit';
import { ProjectBuzzNew } from '@/screens/ProjectBuzzNew';
import { ProjectTableCard } from '@/screens/ProjectTableCard';
import { ProjectApplications } from '@/screens/ProjectApplications';
import { PeopleIndex } from '@/screens/PeopleIndex';
import { PersonDetail } from '@/screens/PersonDetail';
import { ProfileEdit } from '@/screens/ProfileEdit';
import { Account } from '@/screens/Account';
import { HelpWantedIndex } from '@/screens/HelpWantedIndex';
import { EventsIndex } from '@/screens/EventsIndex';
import { EventDetail } from '@/screens/EventDetail';
import { EventEdit } from '@/screens/EventEdit';
import { EventSeries } from '@/screens/EventSeries';
import { ProjectUpdatesFeed } from '@/screens/ProjectUpdatesFeed';
import { ProjectBuzzFeed } from '@/screens/ProjectBuzzFeed';
import { BlogIndex } from '@/screens/BlogIndex';
import { BlogDetail } from '@/screens/BlogDetail';
import { TagsOverview } from '@/screens/TagsOverview';
import { TagsNamespace } from '@/screens/TagsNamespace';
import { TagDetail } from '@/screens/TagDetail';
import { Volunteer } from '@/screens/Volunteer';
import { Sponsor } from '@/screens/Sponsor';
import { Contact } from '@/pages/Contact';
import { StaticPage } from '@/pages/StaticPage';
import { NotFound } from '@/pages/NotFound';
import { LoginPlaceholder } from '@/pages/LoginPlaceholder';
import { PasswordResetRequest } from '@/pages/PasswordResetRequest';
import { PasswordResetConfirm } from '@/pages/PasswordResetConfirm';
import { AccountClaim } from '@/pages/AccountClaim';
import { AccountClaimByPassword } from '@/pages/AccountClaimByPassword';
import { AccountClaimRequestStaffReview } from '@/pages/AccountClaimRequestStaffReview';
import { AccountClaimLegacy } from '@/pages/AccountClaimLegacy';
import { StaffAccountClaimQueue } from '@/pages/StaffAccountClaimQueue';
import { AdminMembers } from '@/pages/AdminMembers';

const router = createBrowserRouter([
  {
    element: <AppShell />,
    children: [
      { path: '/', element: <Home /> },
      { path: '/projects', element: <ProjectsIndex /> },
      { path: '/projects/create', element: <ProjectEdit mode="create" /> },
      { path: '/projects/:slug', element: <ProjectDetail /> },
      { path: '/projects/:slug/edit', element: <ProjectEdit mode="edit" /> },
      { path: '/projects/:slug/table-card', element: <ProjectTableCard /> },
      { path: '/projects/:slug/applications', element: <ProjectApplications /> },
      { path: '/projects/:slug/updates/:number', element: <ProjectDetail anchor="update" /> },
      { path: '/projects/:slug/buzz/:buzzSlug', element: <ProjectDetail anchor="buzz" /> },
      { path: '/projects/:slug/buzz/new', element: <ProjectBuzzNew /> },
      { path: '/help-wanted', element: <HelpWantedIndex /> },
      { path: '/events', element: <EventsIndex /> },
      { path: '/events/past', element: <EventsIndex /> },
      { path: '/events/new', element: <EventEdit mode="create" /> },
      // Before /events/:slug so the series path wins.
      { path: '/events/series/:slug', element: <EventSeries /> },
      { path: '/events/:slug', element: <EventDetail /> },
      { path: '/events/:slug/edit', element: <EventEdit mode="edit" /> },
      { path: '/calendar', element: <Navigate to="/events" replace /> },
      { path: '/people', element: <Navigate to="/members" replace /> },
      { path: '/members', element: <PeopleIndex /> },
      { path: '/members/:slug', element: <PersonDetail /> },
      { path: '/members/:slug/edit', element: <ProfileEdit /> },
      { path: '/project-updates', element: <ProjectUpdatesFeed /> },
      { path: '/project-buzz', element: <ProjectBuzzFeed /> },
      { path: '/blog', element: <BlogIndex /> },
      { path: '/blog/:slug', element: <BlogDetail /> },
      { path: '/tags', element: <TagsOverview /> },
      { path: '/tags/:namespace', element: <TagsNamespace /> },
      { path: '/tags/:namespace/:slug', element: <TagDetail /> },
      { path: '/volunteer', element: <Volunteer /> },
      { path: '/sponsor', element: <Sponsor /> },
      { path: '/account', element: <Account /> },
      { path: '/search', element: <SearchRedirect /> },
      { path: '/pages/:slug', element: <StaticPage /> },
      { path: '/contact', element: <Contact /> },
      { path: '/login', element: <LoginPlaceholder /> },
      { path: '/login/forgot', element: <PasswordResetRequest /> },
      { path: '/login/reset', element: <PasswordResetConfirm /> },
      { path: '/account-claim', element: <AccountClaim /> },
      { path: '/account-claim/by-password', element: <AccountClaimByPassword /> },
      { path: '/account-claim/request-staff-review', element: <AccountClaimRequestStaffReview /> },
      { path: '/account/claim-legacy', element: <AccountClaimLegacy /> },
      { path: '/staff/account-claim', element: <StaffAccountClaimQueue /> },
      { path: '/admin/members', element: <AdminMembers /> },
      { path: '/admin/members/:slug', element: <AdminMembers /> },
      { path: '*', element: <NotFound /> },
    ],
  },
]);

// /search?q=… isn't a separate page in v1 — redirect to /projects with the query preserved.
function SearchRedirect() {
  const q = new URLSearchParams(window.location.search).get('q');
  return <Navigate to={`/projects${q ? `?q=${encodeURIComponent(q)}` : ''}`} replace />;
}

export function App() {
  return (
    <TooltipProvider>
      <NetworkErrorProvider>
        <ApiQueryClientProvider>
          <AuthProvider>
            <RouterProvider router={router} />
            <Toaster richColors closeButton position="bottom-right" />
          </AuthProvider>
        </ApiQueryClientProvider>
      </NetworkErrorProvider>
    </TooltipProvider>
  );
}
