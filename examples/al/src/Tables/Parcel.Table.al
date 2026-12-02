table 71000 Parcel
{
    Caption = 'Parcel';

    fields
    {
        field(1; "Tracking No."; Code[20]) { }
        field(2; "Customer No."; Code[20]) { TableRelation = Customer; }
        field(3; Status; Option) { OptionMembers = Received,"In Transit",Delivered; }
    }

    keys
    {
        key(PK; "Tracking No.") { Clustered = true; }
        key(ByCustomer; "Customer No.") { }
    }
}
