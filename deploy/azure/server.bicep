param name string
param location string
param domain string
param size string
param setupCode string
@secure()
param password string
param identityId string
param backupsTo string
param rootKeyAt string

resource door 'Microsoft.Network/networkSecurityGroups@2025-01-01' = {
  name: name
  location: location
  properties: {
    // There is no way in for SSH. "Run command" in the portal is the command line of this server.
    securityRules: [
      for (rule, i) in [
        { name: 'http', port: '80', protocol: 'Tcp' }
        { name: 'https', port: '443', protocol: 'Tcp' }
        { name: 'http3', port: '443', protocol: 'Udp' }
      ]: {
        name: rule.name
        properties: {
          priority: 100 + i
          direction: 'Inbound'
          access: 'Allow'
          protocol: rule.protocol
          sourceAddressPrefix: '*'
          sourcePortRange: '*'
          destinationAddressPrefix: '*'
          destinationPortRange: rule.port
        }
      }
    ]
  }
}
resource network 'Microsoft.Network/virtualNetworks@2025-01-01' = {
  name: name
  location: location
  properties: {
    addressSpace: { addressPrefixes: ['10.77.0.0/24'] }
    subnets: [{ name: 'server', properties: { addressPrefix: '10.77.0.0/28', networkSecurityGroup: { id: door.id } } }]
  }
}
resource address 'Microsoft.Network/publicIPAddresses@2025-01-01' = {
  name: name
  location: location
  sku: { name: 'Standard' }
  properties: { publicIPAllocationMethod: 'Static' }
}
resource plug 'Microsoft.Network/networkInterfaces@2025-01-01' = {
  name: name
  location: location
  properties: {
    ipConfigurations: [
      {
        name: 'server'
        properties: { subnet: { id: network.properties.subnets[0].id }, publicIPAddress: { id: address.id } }
      }
    ]
  }
}
resource machine 'Microsoft.Compute/virtualMachines@2025-04-01' = {
  name: name
  location: location
  identity: { type: 'UserAssigned', userAssignedIdentities: { '${identityId}': {} } }
  properties: {
    hardwareProfile: { vmSize: size }
    storageProfile: {
      imageReference: { publisher: 'Canonical', offer: 'ubuntu-26_04-lts', sku: 'server', version: 'latest' }
      osDisk: { createOption: 'FromImage', deleteOption: 'Delete', managedDisk: { storageAccountType: 'StandardSSD_LRS' } }
    }
    #disable-next-line adminusername-should-not-be-literal
    osProfile: { computerName: name, adminUsername: 'hirz', adminPassword: password }
    networkProfile: { networkInterfaces: [{ id: plug.id, properties: { deleteOption: 'Delete' } }] }
    securityProfile: { securityType: 'TrustedLaunch', uefiSettings: { secureBootEnabled: true, vTpmEnabled: true } }
  }

  // The deployment is done when somebody can sign in, not before, and it fails when that does not work.
  resource install 'extensions' = {
    name: 'install'
    location: location
    properties: {
      publisher: 'Microsoft.Azure.Extensions'
      type: 'CustomScript'
      typeHandlerVersion: '2.1'
      autoUpgradeMinorVersion: true
      protectedSettings: { script: base64(script) }
    }
  }
}

var ip = address.properties.ipAddress!
var named = empty(domain) ? '--address ${ip}' : '--domain ${domain}'
var script = $'''
#!/bin/sh
cd /root
curl -fsSL --retry 10 --retry-all-errors -o install.sh https://github.com/salemaljebaly/hirz/releases/latest/download/install.sh &&
  HIRZ_SETUP_CODE='${setupCode}' sh install.sh ${named} --restore --backups-to '${backupsTo}' --root-key-at '${rootKeyAt}'
'''

output address string = ip
output open string = 'https://${empty(domain) ? ip : domain}/sign-up#setup=${setupCode}'
