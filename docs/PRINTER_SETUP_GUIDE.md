# Printer Setup Guide for DMS SOLUTION

## Overview

This guide explains how to configure printers in DMS SOLUTION. The system supports two types of printers:

1. **Network Printers**: Connected via network (TCP/IP), processed directly by the backend server
2. **USB / Windows Printers**: Connected locally to a workstation, processed by the Electron Desktop Agent

## Prerequisites

- Admin user with `SET.ManagePrinters` or `PRINTING.Manage` permission
- For USB printers: The DMS Desktop application installed on the workstation

## Supported Printer Types

| Type | Description | Managed By |
|------|-------------|------------|
| `NETWORK` | Network-connected printer via TCP/IP (usually port 9100) | Backend server |
| `USB` | USB printer connected directly to a workstation | Electron Desktop Agent |
| `WINDOWS` | Any Windows-installed printer (USB, Bluetooth, or shared) | Electron Desktop Agent |
| `PDF` | Print to PDF (virtual printer) | Electron Desktop Agent |

## When to Use Each Type

### Network Printers
Use when:
- The printer has a fixed IP address on the network
- Multiple workstations need to print to the same printer
- The printer supports ESC/POS or raw TCP printing (typically thermal receipt printers)
- You want the backend server to manage printing directly

### USB / Windows Printers
Use when:
- The printer is connected via USB to a specific workstation
- The printer is installed as a Windows printer driver
- You want to use Windows printer properties (paper size, orientation, etc.)
- You're using the DMS Desktop application on the workstation

## Setting Up a Network Printer

### Step 1: Add the Printer
1. Navigate to **Settings > Printing > Printers**
2. Click **Add Printer**
3. Fill in the following:
   - **Name**: Internal name (e.g., "Kitchen Network Printer")
   - **Type**: Select "NETWORK"
   - **Target**: 
     - `CASHIER` for receipt printers
     - `KITCHEN` for kitchen order ticket printers
   - **IP Address**: The printer's network IP (e.g., `192.168.1.100`)
   - **Port**: Default 9100 (standard for Epson receipt printers)
   - **Branch**: Assign to a specific branch or leave as "All Branches"
4. Click **Save**

### Step 2: Test the Printer
1. Find the newly created printer in the list
2. Click the **Test** button next to it
3. The backend will send a test page directly to the printer via TCP

## Setting Up a USB / Windows Printer

### Prerequisites
- DMS Desktop application must be installed on the workstation
- The printer must be installed in Windows (check in Control Panel > Devices and Printers)

### Step 1: Identify the Printer in Windows
1. Open **Control Panel > Devices and Printers**
2. Note the exact name of your printer (e.g., "EPSON TM-T20III Receipt", "XP-80C")
3. This name will be used as the `windows_printer_name`

### Step 2: Add the Printer in DMS
1. In the DMS web interface, navigate to **Settings > Printing > Printers**
2. Click **Add Printer**
3. Fill in the following:
   - **Name**: Internal name (e.g., "Cashier USB Printer")
   - **Type**: Select "USB" or "WINDOWS"
   - **Target**: 
     - `CASHIER` for receipt printers
     - `KITCHEN` for kitchen printers
   - **Windows Printer Name**: Exact name as shown in Windows (e.g., "EPSON TM-T20III Receipt")
   - **Device ID**: The identifier for the workstation (e.g., "CASHIER-PC-01" or "KITCHEN-PC-01")
   - **Paper Width**: 80mm (standard) or 58mm (small format)
   - **Branch**: Assign to a specific branch if needed
4. Click **Save**

### Step 3: Configure the Workstation
1. Open the DMS Desktop application
2. Go to **Settings > Device Configuration**
3. Set the **Device Key** to match the `device_id` you used in Step 2 (e.g., "CASHIER-PC-01")
4. Set the **API URL** to point to your backend server
5. Click **Save Configuration**

### Step 4: Test the Printer
1. In the Printer setup page, click **Test** next to your USB printer
2. The Desktop Agent will create a test print job and send it to your printer
3. Verify the test page prints correctly

## Setting Up a Kitchen Printer

### For Network Kitchen Printers
1. Follow "Setting Up a Network Printer" above
2. Set **Target** to `KITCHEN`
3. Set up a printer route (see below) mapping `KOT` jobs to this printer

### For USB/Windows Kitchen Printers
1. Follow "Setting Up a USB / Windows Printer" above
2. Set **Target** to `KITCHEN`
3. Set **Device ID** to the kitchen workstation (e.g., "KITCHEN-PC-01")
4. Set up a printer route mapping `KOT` jobs to this printer

## Setting Up Printer Routes

Printer routes map print job types to specific printers.

### Step 1: Navigate to Routes
1. Go to **Settings > Printing > Routes**
2. Click **Add Route**

### Step 2: Configure the Route
1. **Job Type**: Select the type of print job:
   - `RECEIPT`: Customer receipts
   - `KOT`: Kitchen order tickets
   - `REPORT`: Reports (Z-report, etc.)
2. **Printer**: Select the target printer from the list
3. **Scope Type**: How the route is matched:
   - `DEFAULT`: Catch-all route for this job type
   - `STATION`: Route based on station name
   - `CATEGORY`: Route based on product category
   - `REPORT`: Route for specific report types
4. **Branch**: Assign to a specific branch or leave as "All Branches"
5. **Template**: Optionally select a print template
6. **Active**: Ensure the route is active

### Example Routes
| Job Type | Printer | Scope Type | Notes |
|----------|---------|------------|-------|
| RECEIPT | Cashier Network Printer | DEFAULT | All receipts go to cashier |
| KOT | Kitchen USB Printer | DEFAULT | All KOT go to kitchen |
| KOT | Bar Network Printer | STATION=BAR | Bar-specific items |

## Testing a Printer

### Via the Web Interface
1. Go to **Settings > Printing > Printers**
2. Click the **Test** button next to any printer
3. The system will:
   - For NETWORK printers: Send a test page directly via TCP
   - For USB/WINDOWS printers: Create a test print job for the Desktop Agent

### Via the Desktop Application
1. Open the DMS Desktop application
2. Go to **Settings > Device Configuration > Test Print**
3. Select a printer from the dropdown
4. Click **Test Print**

## Troubleshooting

### Network Printer Not Printing
- Verify the printer is powered on and connected to the network
- Check the IP address is correct
- Verify port 9100 is open on the printer (or your configured port)
- Try telnet: `telnet [printer_ip] [port]`
- Check the backend logs for any errors

### USB/Windows Printer Not Printing
- Verify the Desktop application is running on the workstation
- Check the Device Key matches between the printer configuration and the desktop app
- Verify the printer name matches exactly (case-sensitive) in Windows
- Check that the printer is set as default or is available in Windows
- Look for errors in the Desktop application logs
- Ensure the API URL in the desktop app is correct and the server is accessible

### Print Job Shows "FAILED"
- Check the error message in the print job details
- Common errors:
  - "Printer not found": The printer name or IP is incorrect
  - "Timeout": The printer is not reachable
  - "Access denied": Permissions issue on Windows printer
  - "Printer is not connected": USB printer is disconnected

### Print Job Stays "PENDING" Forever
- For NETWORK printers: Check if the background process queue is running (it runs every 5 seconds)
- For USB printers: Check if the Desktop Agent is running and polling for jobs
- Verify the device key in the printer matches the desktop client

## Best Practices

1. **Use unique Device IDs**: Each workstation should have a unique device key
2. **Match printer names exactly**: The `windows_printer_name` must match Windows exactly
3. **Set appropriate paper widths**: 80mm for standard receipts, 58mm for smaller printers
4. **Test after configuration**: Always run a test print after setting up a new printer
5. **Monitor print jobs**: Regularly check the Print Jobs page for failed jobs
6. **Keep drivers updated**: Ensure Windows printer drivers are up to date for USB printers