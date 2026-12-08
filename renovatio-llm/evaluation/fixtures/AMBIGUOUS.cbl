       IDENTIFICATION DIVISION.
       PROGRAM-ID. AMBIGUOUS.
       ENVIRONMENT DIVISION.
       INPUT-OUTPUT SECTION.
       FILE-CONTROL.
           SELECT SOURCE-FILE ASSIGN TO SRC
               ORGANIZATION IS INDEXED RECORD KEY IS SOURCE-ID.
           SELECT TARGET-A ASSIGN TO TARGA
               ORGANIZATION IS INDEXED RECORD KEY IS MATCH-KEY.
           SELECT TARGET-B ASSIGN TO TARGB
               ORGANIZATION IS INDEXED RECORD KEY IS MATCH-KEY.
       DATA DIVISION.
       FILE SECTION.
       FD SOURCE-FILE.
       01 SOURCE-RECORD.
          05 SOURCE-ID PIC X(8).
          05 LINK-ID PIC X(8).
       FD TARGET-A.
       01 TARGET-A-RECORD.
          05 MATCH-KEY PIC X(8).
       FD TARGET-B.
       01 TARGET-B-RECORD.
          05 MATCH-KEY PIC X(8).
       PROCEDURE DIVISION.
       MAIN.
      * evaluation spacing
      * evaluation spacing
      * evaluation spacing
      * evaluation spacing
           MOVE LINK-ID TO MATCH-KEY.
           STOP RUN.
