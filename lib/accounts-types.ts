// Tipuri partajate (client + server) pentru starea contului.
export interface AccountStatus {
  email: string;
  totpEnabled: boolean;
  recoveryLeft: number;
  /** contul se salvează în baza de date (necesar pentru 2FA) */
  persistent: boolean;
}
