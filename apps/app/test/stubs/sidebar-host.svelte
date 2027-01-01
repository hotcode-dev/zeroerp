<script lang="ts">
  import AppSidebar from "#lib/components/AppSidebar.svelte";
  import * as Sidebar from "#lib/components/ui/sidebar";
</script>

<!-- Mirrors routes/+layout.svelte: AppSidebar requires the Sidebar.Provider context. -->
<Sidebar.Provider>
  <AppSidebar />
</Sidebar.Provider>