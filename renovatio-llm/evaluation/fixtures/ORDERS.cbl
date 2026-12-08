       IDENTIFICATION DIVISION.
       PROGRAM-ID. ORDERS.
       ENVIRONMENT DIVISION.
       INPUT-OUTPUT SECTION.
       FILE-CONTROL.
           SELECT ORDER-FILE ASSIGN TO ORDERS
               ORGANIZATION IS INDEXED RECORD KEY IS ORDER-NO.
           SELECT CUSTOMER-FILE ASSIGN TO CUSTOMERS
               ORGANIZATION IS INDEXED RECORD KEY IS CUSTOMER-CODE.
       DATA DIVISION.
       FILE SECTION.
       FD ORDER-FILE.
       01 ORDER-RECORD.
          05 ORDER-NO PIC X(8).
          05 BUYER-CODE PIC X(8).
       FD CUSTOMER-FILE.
       01 CUSTOMER-RECORD.
          05 CUSTOMER-CODE PIC X(8).
          05 LOOKUP-CODE PIC X(8).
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
           MOVE BUYER-CODE TO LOOKUP-CODE.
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
      * evaluation spacing
      * evaluation spacing
      * evaluation spacing
      * evaluation spacing
      * evaluation spacing
           MOVE LOOKUP-CODE TO CUSTOMER-CODE.
           STOP RUN.
