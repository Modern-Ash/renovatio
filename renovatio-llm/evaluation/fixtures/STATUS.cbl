       IDENTIFICATION DIVISION.
       PROGRAM-ID. STATUSCASE.
       ENVIRONMENT DIVISION.
       INPUT-OUTPUT SECTION.
       FILE-CONTROL.
           SELECT SOURCE-FILE ASSIGN TO SRC
               ORGANIZATION IS INDEXED RECORD KEY IS SOURCE-ID.
           SELECT TARGET-FILE ASSIGN TO TGT
               ORGANIZATION IS INDEXED RECORD KEY IS TARGET-ID.
       DATA DIVISION.
       FILE SECTION.
       FD SOURCE-FILE.
       01 SOURCE-RECORD.
          05 SOURCE-ID PIC X(8).
          05 SOURCE-STATUS PIC X(8).
       FD TARGET-FILE.
       01 TARGET-RECORD.
          05 TARGET-ID PIC X(8).
          05 TARGET-STATUS PIC X(8).
       PROCEDURE DIVISION.
       MAIN.
      * evaluation spacing
      * evaluation spacing
      * evaluation spacing
      * evaluation spacing
      * evaluation spacing
      * evaluation spacing
      * evaluation spacing
      * evaluation spacing
      * evaluation spacing
      * evaluation spacing
      * evaluation spacing
      * evaluation spacing
      * evaluation spacing
      * evaluation spacing
      * evaluation spacing
      * evaluation spacing
      * evaluation spacing
      * evaluation spacing
      * evaluation spacing
      * evaluation spacing
      * evaluation spacing
      * evaluation spacing
           MOVE SOURCE-STATUS TO TARGET-STATUS.
           STOP RUN.
