import Dashboard from "@/components/Dashboard";

// Coaja statică se servește instant; datele vin din /api/state (memorie pe server, fără așteptare după baza de date).
export default function Home() {
  return <Dashboard />;
}
