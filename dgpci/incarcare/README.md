# Încărcare date DGPCI (Piața auto)

Site-ul DGPCI nu permite descărcarea automată de pe serverele GitHub, așa că arhiva lunii se urcă aici. Restul se face singur.

1. Pe dgpci.mai.gov.ro → Statistici, descarcă arhiva „Înmatriculări <luna> <anul>” (.rar sau .zip).
2. Aici, în folderul `dgpci/incarcare`: **Add file → Upload files**, alegi arhiva, apoi **Commit changes**.
3. În câteva minute GitHub verifică fișierele, face controlul cu ACEA, actualizează pagina „Piața Auto România” și șterge arhiva de aici.

- Dacă arhiva are peste 25 MB (limita GitHub pentru încărcare din browser), dezarhiveaz-o și urcă doar fișierele Excel ale lunii: `AAAALL_Autovehicule_Marfuri.xlsx`, `AAAALL_Autotractoare.xlsx`, `AAAALL_Autobuze_Microbuze.xlsx`, `AAAALL_Vehicule_Speciale.xlsx`, `AAAALL_Semiremorci.xlsx`, `AAAALL_Remorci.xlsx` și `AAAALL_Acea.xlsx`.
- Dacă ceva nu e în regulă (lipsește un fișier, controlul ACEA nu se potrivește), GitHub trimite e-mail cu motivul, iar fișierele rămân aici.
- Din ziua 3 a lunii, dacă luna trecută încă lipsește, GitHub trimite zilnic (până pe 10) un e-mail de reamintire.
- Nu șterge acest fișier README.
